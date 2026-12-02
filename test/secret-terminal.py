"""Exercise secret prompting with an actual terminal and the CLI under test."""
import errno
import os
import pty
import select
import subprocess
import sys
import time

master, slave = pty.openpty()
process = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
os.close(slave)
output = bytearray()
sent = False
deadline = time.monotonic() + 15
try:
    while time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            try:
                data = os.read(master, 16384)
            except OSError as exc:
                if exc.errno == errno.EIO:
                    break
                raise
            if not data:
                break
            output.extend(data)
            if not sent and b'BFLASH_TEST_SECRET (hidden):' in output:
                os.write(master, b'secret-with-space 42\n')
                sent = True
    code = process.wait(timeout=2)
    assert sent and code == 0, (sent, code, bytes(output))
    assert b'secret-with-space 42' not in output, 'secret was echoed'
    assert b'SECRET_OK' in output, bytes(output)
finally:
    if process.poll() is None:
        process.kill()
    os.close(master)
