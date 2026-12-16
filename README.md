# PlainDo Core

Shared TypeScript packages for PlainDo App, PlainDo-MCP, and independent consumers.

| Package | Responsibility |
| --- | --- |
| [`@plaindo/gtdtxt-core`](packages/gtdtxt-core/README.md) | Read and update GTD.txt collections while preserving source text. |
| [`@plaindo/dav-core`](packages/dav-core/README.md) | CalDAV discovery, iCalendar, versioned calendar writes, and synchronization through a host transport. |
| [`@plaindo/gtdtxt-dav`](packages/gtdtxt-dav/README.md) | Transfer validation and conversion between GTD.txt records and calendar events. |

Use npm and Node.js 20 or later. `npm ci` installs the locked workspace. `npm test` builds and runs the behavioral fixtures. `npm run test:pack` packs the three packages and installs them in temporary Node projects, including a consumer with only the DAV package.

The initial extraction preserves the CalDAV implementation from PlainDo App `c47d2c92f76b4d398bb948f9f526a68406f3a086`. Its transport is supplied by the program using it. The next integration steps are to replace the App and MCP copies with versioned package builds and then expand the shared DAV implementation.

## Versioned package builds

Run the **Core tests** workflow manually on the candidate commit. Download the `plaindo-core-<commit>` artifact after both Node jobs pass. It contains the npm tarballs used in the consumer tests, their `SHA256SUMS.txt`, and the checkout's `SOURCE-SHA.txt`. Verify the checksums and attach those same files to the GitHub release for that commit. Use a tag matching the three package versions, such as `v0.1.0`, and enable immutable releases in the repository settings before publishing.

Consumers install the versioned `.tgz` asset URLs from the release. Use only the DAV tarball for a DAV-only project. Install all three URLs in one npm command when consuming `@plaindo/gtdtxt-dav`, so its internal dependencies resolve to the other two tarballs of the same version. Commit the generated `package.json` and `package-lock.json`. Check the resolved release URLs and npm integrity fields, then verify `npm ci` in a clean checkout before removing the old package sources. Use the supported Node version for each product and confirm that the packaged application starts without access to GitHub.

The packages are distributed under the [BSD 3-Clause License](LICENSE). Runtime dependencies carry their own licenses.
