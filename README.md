# Buildflash 0.2.0

Run a repo with one command. Buildflash detects its stack, installs the tools and dependencies it needs, and starts the app. The npm package is buildflash and its executable is bflash.

## Start

Extract the source ZIP. From its buildflash directory on Windows, run:

    .\bflash.cmd run "C:\path\to\repo"

Or clone and start a repository in one step:

    .\bflash.cmd run github.com/owner/repo

On macOS or Linux use ./bflash run /path/to/repo or ./bflash run https://github.com/owner/repo. These launchers download a checksum-verified private Node runtime using the operating system's downloader. The Linux x64 standalone archive includes Node and npm and can start offline. Extract it and invoke ./bflash from its location. No global PATH edits or administrator installation are required. First-time project dependency and toolchain downloads require network access.

For an existing npm installation, use npm install -g ./buildflash-0.2.0.tgz. The npm entry point requires Node 22.13 or later.

## Commands

- bflash init reviews the language, tools, dependency commands, required environment names, start command and setup steps. Type edit at the dependency prompt to edit declarations. Explicit dependency edits are saved in the plan and update the project manifest during run. Enter keeps defaults. Final confirmation saves .buildflash.json. Unedited fields follow the current repo.
- bflash check -y prints and accepts the plan without prompting, executing repo scripts or changing files. It identifies values still needed at launch.
- bflash run works directly without init. It provisions compatible tools, installs dependencies, fills .env, runs setup steps and attaches the foreground app. Ctrl+C stops the app. Child failures return a nonzero exit status.
- bflash run URL clones a repository (HTTPS or SSH, or a host path such as github.com/owner/repo) into the current directory, or into --dir, then runs it. A later run with the same URL reuses the checkout. Git is provisioned privately when it is missing. Browser links such as github.com/owner/repo/tree/BRANCH/FOLDER clone that branch and run that folder. Private repositories work with credentials git already has (Git Credential Manager, gh auth login, an SSH agent). Buildflash never opens a password prompt; when a repository is missing, private or unreachable it explains why and what to do.
- bflash run -- ARGS passes the remaining arguments to the app, adding the separator that npm, cargo run and dotnet run need.
- All commands accept the project directory as PATH or --dir PATH. When the top level has no project and exactly one subdirectory does, Buildflash uses that subdirectory. Use --help and --version for CLI information.

## Detection and provisioning

| Repository | Dependency installation | Typical entry point |
|---|---|---|
| package.json | npm, pnpm, Yarn or Bun, using lockfiles and packageManager | start, dev or serve script, main/module, server.js, app.js or index.js |
| deno.json, deno.jsonc | deno install (Deno 2) | start, dev or serve task, or main.ts |
| requirements.txt, pyproject.toml, Pipfile, setup.py, main.py, app.py | isolated pip, uv, Poetry or Pipenv | Django, FastAPI (uvicorn), Flask, Streamlit, main.py, app.py, run.py, server.py or a declared script |
| go.mod | go mod download | root main package or cmd entry |
| Cargo.toml | cargo build | binary target |
| Gemfile | bundle install | Rails, Rack or main.rb |
| composer.json | composer install | start script, Artisan or public/index.php |
| pom.xml | Maven or mvnw compile | Spring Boot, Quarkus or exec:java with a main class |
| build.gradle(.kts), settings.gradle(.kts) | Gradle or gradlew classes | Spring Boot bootRun, Quarkus or the application plugin's run |
| *.csproj, *.fsproj, *.vbproj, *.sln, *.slnx | dotnet restore | the solution's single executable or web project |
| mix.exs | Hex, Rebar and mix deps.get | Phoenix phx.server or mix run |
| index.html only | none | built-in static server on PORT (default 8000) |

Buildflash inspects README commands and setup notes, the Procfile web process, Dockerfile stages and JSON CMD, Compose service images, common version declarations and .env.example. Version pins come from files such as .nvmrc, .python-version, .tool-versions, .java-version, global.json, rust-toolchain and the manifests themselves. Java projects built with an older Gradle wrapper get a JDK that Gradle version can run, and .NET projects get the SDK major version their target framework needs. When several languages are present and only one has a start command, such as a Python app with a package.json for formatting tools, Buildflash uses that one. Missing toolchains use a private micromamba installation and conda-forge packages. .NET SDKs come from Microsoft's release archives, verified against the published SHA-512 checksums, and any installed SDK of the required major version is reused. On Linux systems without ICU, a private copy is added for .NET. Projects with git-sourced dependencies (npm github: specs, git+https requirements, Cargo, Gemfile and mix git dependencies, Composer VCS repositories) get git added to their toolchain. Gradle daemons and .NET build servers are disabled so nothing keeps running after the app exits; set GRADLE_OPTS or the MSBuild variables yourself to override this. The default cache lives in ~/.buildflash and BUILDFLASH_HOME can override it. Downloads and installs are reused between runs. Default package-manager commands can modify the checkout and execute project lifecycle scripts. Run trusted repositories.

Existing .env values are preserved. Blank or recognized placeholder values for required names trigger hidden input. An unattended run stops when input is required. Secrets supplied through the process environment stay out of the saved plan.

## Boundaries

Detection handles conventional single-application layouts and common manifest syntax. Choose a subdirectory for a monorepo. Ambiguous commands, unresolved service configuration and unsupported version constraints produce diagnostics. Buildflash identifies external services but does not automatically provision arbitrary database servers, Docker daemons, OS SDKs or remote accounts. Private registry credentials and other real secrets must come from their owner. Managed packages depend on platform availability: conda-forge has no Windows build of Elixir or Erlang, and Gradle has no ARM64 Linux build. On Windows without long path support, packages with very deep folder trees can fail to extract when BUILDFLASH_HOME is itself a long path. The static server binds 127.0.0.1 unless HOST is set, and it does not serve dotfiles. The Linux standalone targets glibc x64. The source launchers target x64 and ARM64 on Windows, macOS and glibc Linux. The Unix download launcher uses curl or wget, tar and a SHA-256 utility.

## Tests and packaging

Run npm test from the source directory. Fixtures cover every supported language. The offline suite exercises real Node and Python apps, terminal prompts, child signals, download integrity and managed provisioning with a substituted upstream. To exercise the actual registries on a clean host, run node scripts/test-live.js. Optional arguments select individual fixtures (node, python, go, rust, ruby, php, deno, bun, java, gradle, dotnet, elixir).

npm pack produces the npm tarball. To reproduce the Linux standalone with a matching official Node distribution and a Linux build toolchain, run python3 scripts/build-linux.py --node-root /path/to/node-distribution --output ./dist/bflash.

## License

MIT © 2026 kamonsarthak. Bundled third-party components retain their respective licenses.
