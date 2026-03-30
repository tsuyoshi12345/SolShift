# Publication Guide

This repository can be published as a research artifact, but publication should distinguish between SolShift-authored code and bundled third-party material.

## Safe default for paper release

The safest publication pattern is:

1. Publish SolShift-authored source code under the MIT License.
2. Include [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
3. Preserve upstream license files for vendored third-party code such as `experiment/lib/forge-std`.
4. Distribute instructions for obtaining datasets and toolchains separately instead of repackaging them in the release artifact.

## Datasets

Datasets under `experiment/dataset` should be treated as third-party material unless explicitly stated otherwise.

- `experiment/dataset/smartbugs-curated` comes from the upstream SmartBugs Curated repository.
- The upstream repository is Apache-2.0 at the repository level.
- The upstream project also states that the Solidity contract files retain their original licenses.

For that reason, the safest paper release is to avoid redistributing the dataset itself unless you have separately reviewed the contract provenance and license headers.

## Toolchains and binaries

- `py-solc-x` is MIT-licensed, but it may download the upstream Solidity compiler binary.
- The upstream Solidity compiler (`solc`) is GPL-3.0.

Using `solc` as an external tool is fine for normal research use. However, if you publish a container, VM image, or artifact bundle that includes the compiler binary, you should treat that binary as a separately licensed component and comply with its terms.

## Suggested release contents

Recommended to include:

- SolShift source code
- [LICENSE](LICENSE)
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- Experiment setup instructions
- Scripts that download dependencies or datasets from their upstream sources

Recommended to exclude unless separately reviewed:

- Third-party datasets copied into the repository
- Downloaded compiler binaries
- Prebuilt environments that bundle extra tools without their notices

## Short statement for a paper or artifact page

You may use wording like this:

"The SolShift source code is released under the MIT License. Third-party libraries, datasets, and external tools remain subject to their respective upstream licenses; see THIRD_PARTY_NOTICES.md for details."
