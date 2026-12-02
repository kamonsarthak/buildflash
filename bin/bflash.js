#!/usr/bin/env node
'use strict';
require('../lib/cli').main(process.argv.slice(2)).catch(error=>{
  console.error('bflash: '+error.message);
  process.exitCode=error.status || 1;
});
