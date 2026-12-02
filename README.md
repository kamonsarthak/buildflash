# Buildflash 0.1.0

Run a repo with one command. Buildflash detects its stack, installs the tools and dependencies it needs, and starts the app. The npm package is buildflash and its executable is bflash.

## Start

Extract the source ZIP. From its buildflash directory on Windows, run:

    .\bflash.cmd run --dir "C:\path\to\repo"

On macOS or Linux use ./bflash run --dir /path/to/repo. These launchers download a checksum-verified private Node runtime using the operating system's downloader. The Linux x64 standalone archive includes Node and npm and can start offline. Extract it and invoke ./bflash from its location. No global PATH edits or administrator installation are required. First-time project dependency and toolchain downloads require network access.

For an existing npm installation, use npm install -g ./buildflash-0.1.0.tgz. The npm entry point requires Node 22.13 or later.

## Commands

- bflash init reviews the language, tools, dependency commands, required environment names, start command and setup steps. Type edit at the dependency prompt to edit declarations. Explicit dependency edits are saved in the plan and update the project manifest during run. Enter keeps defaults. Final confirmation saves .buildflash.json. Unedited fields follow the current repo.
- bflash check -y prints and accepts the plan without prompting, executing repo scripts or changing files. It identifies values still needed at launch.
- bflash run works directly without init. It provisions compatible tools, installs dependencies, fills .env, runs setup steps and attaches the foreground app. Ctrl+C stops the app. Child failures return a nonzero exit status.
- All commands accept --dir PATH. Use --help and --version for CLI information.

## Detection and provisioning

| Repository | Dependency installation | Typical entry point |
|---|---|---|
| package.json | npm, pnpm or Yarn, using lockfiles and packageManager | start, dev or serve script |
| requirements.txt, pyproject.toml, main.py | isolated pip, uv or Poetry | main.py, Django or a declared script |
| go.mod | go mod download | root main package or cmd entry |
| Cargo.toml | cargo build | binary target |
| Gemfile | bundle install | Rails, Rack or main.rb |
| composer.json | composer install | start script, Artisan or public/index.php |

Buildflash inspects README commands and setup notes, Dockerfile stages and JSON CMD, Compose service images, common version declarations and .env.example. Missing toolchains use a private micromamba installation and conda-forge packages. The default cache lives in ~/.buildflash and BUILDFLASH_HOME can override it. Downloads and installs are reused between runs. Default package-manager commands can modify the checkout and execute project lifecycle scripts. Run trusted repositories.

Existing .env values are preserved. Blank or recognized placeholder values for required names trigger hidden input. An unattended run stops when input is required. Secrets supplied through the process environment stay out of the saved plan.

## Boundaries

Detection handles conventional single-application layouts and common manifest syntax. Choose a subdirectory for a monorepo. Ambiguous commands, unresolved service configuration and unsupported version constraints produce diagnostics. Buildflash identifies external services but does not automatically provision arbitrary database servers, Docker daemons, OS SDKs or remote accounts. Private registry credentials and other real secrets must come from their owner. Managed packages depend on platform availability. The Linux standalone targets glibc x64. The source launchers target x64 and ARM64 on Windows, macOS and glibc Linux. The Unix download launcher uses curl or wget, tar and a SHA-256 utility.

## Tests and packaging

Run npm test from the source directory. Fixtures cover all six languages. The offline suite exercises real Node and Python apps, terminal prompts, child signals, download integrity and managed provisioning with a substituted upstream. To exercise the actual registries on a clean host, run node scripts/test-live.js. Optional arguments select individual fixtures (node, python, go, rust, ruby, php).

npm pack produces the npm tarball. To reproduce the Linux standalone with a matching official Node distribution and a Linux build toolchain, run python3 scripts/build-linux.py --node-root /path/to/node-distribution --output ./dist/bflash.

## License

MIT © 2026 kamonsarthak. Bundled third-party components retain their respective licenses.
