# Third-Party Notices

This document clarifies the license boundaries for code, tools, and datasets used by SolShift.

## SolShift source code

Unless otherwise noted, original source code authored for SolShift is licensed under the MIT License in [LICENSE](LICENSE).

The top-level MIT license does not relicense third-party code, datasets, or external tools that are included in this repository or obtained separately at runtime.

In this document, `Apache-2.0 OR MIT` means the upstream project offers a dual license and recipients may choose either license. For vendored dual-licensed code included in this repository, SolShift uses the MIT option unless noted otherwise.

## Vendored third-party material

### experiment/lib/forge-std

- Path: `experiment/lib/forge-std`
- Upstream: <https://github.com/foundry-rs/forge-std>
- Upstream license options: Apache-2.0 OR MIT
- Status: vendored third-party code used in this repository under the MIT option; upstream license files are preserved in that directory.

### experiment/dataset/smartbugs-curated

- Path: `experiment/dataset/smartbugs-curated`
- Upstream: <https://github.com/smartbugs/smartbugs-curated>
- Repository license: Apache-2.0
- Important note: the upstream project states that the Solidity contract files in the dataset retain their original licenses. Treat these contracts as third-party material and review contract headers and provenance before redistribution.

## External tools and packages used by this repository

- Node.js: MIT. If you redistribute packaged environments containing Node.js, include any upstream notices that apply to the distributed build.
- npm package `solc`: MIT.
- `solc-typed-ast`: Apache-2.0.
- `py-solc-x`: MIT.
- Foundry: Apache-2.0 OR MIT.
- `hyperfine`: Apache-2.0 OR MIT.
- Solidity compiler (`solc`) downloaded by `py-solc-x`: GPL-3.0 upstream.

Using `solc` as an external tool does not change the license of SolShift source code. However, redistributing the compiler binary itself, or a container/archive that bundles it, may require GPL-3.0 compliance.

## Practical guidance

- Keep upstream license files for vendored components.
- You may describe SolShift-authored source code as MIT.
- Do not imply that bundled third-party datasets or unrelated third-party material are relicensed to MIT by the repository root license.
- If you publish archives, containers, benchmark bundles, or replication packages that include datasets or compiler binaries, review and include the relevant upstream license texts and notices.

## For academic publication

Recommended practice for paper artifacts, replication packages, and public releases:

- Publish SolShift-authored source code together with [LICENSE](LICENSE) and this notice file.
- Preserve the upstream license files already present in `experiment/lib/forge-std`.
- Prefer distributing dataset acquisition instructions instead of redistributing third-party datasets directly.
- If you redistribute `experiment/dataset/smartbugs-curated`, review the license and provenance of the included contract files, not only the repository-level Apache-2.0 notice.
- Do not bundle `solc` binaries downloaded by `py-solc-x` unless you are prepared to comply with the upstream GPL-3.0 terms for that redistribution.
- If you publish a container image or VM image, include the corresponding third-party notices for all bundled tools.
