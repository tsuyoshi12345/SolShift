// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";

abstract contract SnapshotHelper is Test {
    struct ConfiguredGetterSnapshotSpec {
        string[] labels;
        string[] targets;
        string[] signatures;
        string[] argAliases;
        uint256[] returnOffsets;
    }

    function _emitEvidenceUint(string memory key, uint256 value) internal {
        emit log_string(string.concat("[EVIDENCE] ", key, "=", vm.toString(value)));
    }

    function _emitEvidenceBeforeAfter(
        string memory label,
        uint256 beforeValue,
        uint256 afterValue
    ) internal {
        emit log_string(
            string.concat(
                "[EVIDENCE] ",
                label,
                "Before=",
                vm.toString(beforeValue),
                " ",
                label,
                "After=",
                vm.toString(afterValue)
            )
        );
    }

    function _emitEvidenceInitial(
        string memory label,
        uint256 value
    ) internal {
        emit log_string(
            string.concat("[EVIDENCE] ", label, "Initial=", vm.toString(value))
        );
    }

    function _emitEvidenceTriple(
        string memory label,
        uint256 initialValue,
        uint256 beforeValue,
        uint256 afterValue
    ) internal {
        emit log_string(
            string.concat(
                "[EVIDENCE] ",
                label,
                "Initial=",
                vm.toString(initialValue),
                " ",
                label,
                "Before=",
                vm.toString(beforeValue),
                " ",
                label,
                "After=",
                vm.toString(afterValue)
            )
        );
    }

    function _readUint(
        address target,
        bytes memory callData,
        string memory errorMessage
    ) internal view returns (uint256) {
        return _readUintAtOffset(target, callData, 0, errorMessage);
    }

    function _readUintAtOffset(
        address target,
        bytes memory callData,
        uint256 wordOffset,
        string memory errorMessage
    ) internal view returns (uint256) {
        (bool ok, bytes memory data) = target.staticcall(callData);
        uint256 needed = (wordOffset + 1) * 32;
        require(ok && data.length >= needed, errorMessage);
        uint256 value;
        assembly {
            value := mload(add(add(data, 32), mul(wordOffset, 32)))
        }
        return value;
    }

    function _captureConfiguredGetterSnapshots(
        string memory configToml,
        address contractAddress,
        address attackerAddress,
        address victimAddress
    ) internal view returns (uint256[] memory values) {
        ConfiguredGetterSnapshotSpec memory spec = _loadConfiguredGetterSnapshotSpec(configToml);
        values = new uint256[](spec.labels.length);

        for (uint256 i = 0; i < spec.labels.length; i++) {
            values[i] = _readConfiguredGetterSnapshot(
                spec.targets[i],
                spec.signatures[i],
                spec.argAliases[i],
                spec.returnOffsets[i],
                contractAddress,
                attackerAddress,
                victimAddress
            );
        }
    }

    function _emitConfiguredGetterSnapshots(
        string memory configToml,
        string memory prefix,
        address contractAddress,
        address attackerAddress,
        address victimAddress,
        uint256[] memory beforeValues
    ) internal {
        ConfiguredGetterSnapshotSpec memory spec = _loadConfiguredGetterSnapshotSpec(configToml);
        require(
            spec.labels.length == beforeValues.length,
            "Configured getter snapshot count mismatch"
        );

        for (uint256 i = 0; i < spec.labels.length; i++) {
            uint256 afterValue = _readConfiguredGetterSnapshot(
                spec.targets[i],
                spec.signatures[i],
                spec.argAliases[i],
                spec.returnOffsets[i],
                contractAddress,
                attackerAddress,
                victimAddress
            );
            _emitEvidenceBeforeAfter(
                string.concat(prefix, spec.labels[i]),
                beforeValues[i],
                afterValue
            );
        }
    }

    function _emitConfiguredGetterTripleSnapshots(
        string memory configToml,
        string memory prefix,
        address contractAddress,
        address attackerAddress,
        address victimAddress,
        uint256[] memory initialValues,
        uint256[] memory beforeValues
    ) internal {
        ConfiguredGetterSnapshotSpec memory spec = _loadConfiguredGetterSnapshotSpec(configToml);
        require(
            spec.labels.length == initialValues.length,
            "Initial getter snapshot count mismatch"
        );
        require(
            spec.labels.length == beforeValues.length,
            "Before getter snapshot count mismatch"
        );

        for (uint256 i = 0; i < spec.labels.length; i++) {
            uint256 afterValue = _readConfiguredGetterSnapshot(
                spec.targets[i],
                spec.signatures[i],
                spec.argAliases[i],
                spec.returnOffsets[i],
                contractAddress,
                attackerAddress,
                victimAddress
            );
            _emitEvidenceTriple(
                string.concat(prefix, spec.labels[i]),
                initialValues[i],
                beforeValues[i],
                afterValue
            );
        }
    }

    function _loadConfiguredGetterSnapshotSpec(
        string memory configToml
    ) internal view returns (ConfiguredGetterSnapshotSpec memory spec) {
        if (!_hasTomlKey(configToml, ".test", "snapshot_getter_labels")) {
            spec.labels = new string[](0);
            spec.targets = new string[](0);
            spec.signatures = new string[](0);
            spec.argAliases = new string[](0);
            return spec;
        }

        spec.labels = vm.parseTomlStringArray(configToml, ".test.snapshot_getter_labels");
        spec.targets = vm.parseTomlStringArray(configToml, ".test.snapshot_getter_targets");
        spec.signatures = vm.parseTomlStringArray(configToml, ".test.snapshot_getter_signatures");

        if (_hasTomlKey(configToml, ".test", "snapshot_getter_arg_aliases")) {
            spec.argAliases = vm.parseTomlStringArray(configToml, ".test.snapshot_getter_arg_aliases");
        } else {
            spec.argAliases = new string[](spec.labels.length);
        }

        if (_hasTomlKey(configToml, ".test", "snapshot_getter_return_offsets")) {
            spec.returnOffsets = vm.parseTomlUintArray(configToml, ".test.snapshot_getter_return_offsets");
        } else {
            spec.returnOffsets = new uint256[](spec.labels.length);
        }

        require(spec.labels.length == spec.targets.length, "snapshot_getter_targets length mismatch");
        require(spec.labels.length == spec.signatures.length, "snapshot_getter_signatures length mismatch");
        require(spec.labels.length == spec.argAliases.length, "snapshot_getter_arg_aliases length mismatch");
        require(spec.labels.length == spec.returnOffsets.length, "snapshot_getter_return_offsets length mismatch");
    }

    function _hasTomlKey(
        string memory configToml,
        string memory rootKey,
        string memory expectedKey
    ) internal view returns (bool) {
        string[] memory keys = vm.parseTomlKeys(configToml, rootKey);
        bytes32 expectedHash = keccak256(bytes(expectedKey));

        for (uint256 i = 0; i < keys.length; i++) {
            if (keccak256(bytes(keys[i])) == expectedHash) {
                return true;
            }
        }

        return false;
    }

    function _readConfiguredGetterSnapshot(
        string memory targetAlias,
        string memory getterSignature,
        string memory argAlias,
        uint256 returnOffset,
        address contractAddress,
        address attackerAddress,
        address victimAddress
    ) internal view returns (uint256) {
        address target = _resolveSnapshotAddressAlias(
            targetAlias,
            contractAddress,
            attackerAddress,
            victimAddress
        );

        bytes memory callData;
        if (bytes(argAlias).length == 0) {
            callData = abi.encodeWithSignature(getterSignature);
        } else {
            address argument = _resolveSnapshotAddressAlias(
                argAlias,
                contractAddress,
                attackerAddress,
                victimAddress
            );
            callData = abi.encodeWithSignature(getterSignature, argument);
        }

        return _readUintAtOffset(target, callData, returnOffset, string.concat("Getter snapshot failed: ", getterSignature));
    }

    function _resolveSnapshotAddressAlias(
        string memory aliasName,
        address contractAddress,
        address attackerAddress,
        address victimAddress
    ) internal pure returns (address) {
        bytes32 aliasHash = keccak256(bytes(aliasName));

        if (aliasHash == keccak256(bytes("contract"))) {
            return contractAddress;
        }
        if (aliasHash == keccak256(bytes("attacker"))) {
            return attackerAddress;
        }
        if (aliasHash == keccak256(bytes("victim"))) {
            return victimAddress;
        }

        revert(string.concat("Unsupported snapshot alias: ", aliasName));
    }
}