# SolShift 
a tool that automatically upgrades Solidity smart contracts from older versions (0.4.x) to newer versions (0.8.x). Using AST (Abstract Syntax Tree)-based transformation, over 99 upgraders automate the migration between the following versions:

0.4.x → 0.5.x → 0.6.x → 0.7.x → 0.8.x

### System Requirements

- **Node.js** v16 or later
- **npm** or yarn
- **Python** 3.9 or later

#### Option(experiment)

- **Foundry** (forge / cast / anvil) - Required to run **experiment**

### install

```bash
# clone the repository
git clone https://github.com/tsuyoshi12345/SolShift.git
cd SolShift

# install Node.js
npm install
# Install Python dependencies
pip install -r requirements.txt
```

> **Note**: py-solc-x automatically downloads the Solidity compiler (solc) binary. An internet connection is required for the first execution.

<details>
<summary> Install Foundry (Option) </summary>

```bash
curl -L https://foundry.paradigm.xyz | bash
foundryup
```

This is only required when performing reentrancy verification experiments in **experiment**

</details>

### Usage

```bash
# Basic Usage
python src/pipeline.py samples/OldContract.sol

# Specifying a target version
python src/pipeline.py samples/OldContract.sol --from 0.4 --to 0.8

# Translate 0.4 -> 0.5
python src/pipeline.py samples/OldContract.sol --from 0.4 --to 0.5

# Specify output directory
python src/pipeline.py samples/OldContract.sol -o ./upgraded

# Specify solc version
python src/pipeline.py samples/OldContract.sol --solc-version 0.4.26

# Use specific upgraders only
python src/pipeline.py samples/OldContract.sol --upgraders constructor,constantToView

# Show available version transitions
python src/pipeline.py --list-transitions

# Remove intermediate files
python src/pipeline.py samples/OldContract.sol --clean
```

### License

The original source code of SolShift is licensed under the MIT License. See [LICENSE](LICENSE).

This repository also uses or includes third-party tools, libraries, and datasets that remain under their own licenses. In particular:

- `py-solc-x` may download the Solidity compiler (`solc`). The upstream Solidity compiler is GPL-3.0.
- `experiment/lib/forge-std` is provided upstream under a dual license (`Apache-2.0 OR MIT`). In this repository, it is used under the MIT option while preserving the upstream license files.
- `experiment/dataset/smartbugs-curated` is third-party dataset material. The upstream repository metadata is Apache-2.0, while the included contract files retain their original licenses according to the upstream project.

The top-level MIT license does not relicense third-party code or datasets bundled in this repository. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details.

For paper or artifact publication, see [PUBLICATION_GUIDE.md](PUBLICATION_GUIDE.md) before bundling datasets, compiler binaries, or prebuilt environments.

Note: Parts of this system were developed with the assistance of generative AI.
