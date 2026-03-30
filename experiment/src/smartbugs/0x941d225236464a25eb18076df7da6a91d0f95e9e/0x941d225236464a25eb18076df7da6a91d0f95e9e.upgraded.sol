// SPDX-License-Identifier: UNLICENSED
// Restored from AST - Target version: 0.8.1
// Original source: 0x941d225236464a25eb18076df7da6a91d0f95e9e.0.7.sol
// Applied upgraders: SafeMathRemovalUpgrader, ExponentiationAssociativityUpgrader, AssertPanicUpgrader, BytesEncodingCheckUpgrader, ConstantPrecisionUpgrader, ByteToBytes1Upgrader, addressBytesConversion, addressLiteralConversion, intLiteralConversion, enumLiteralConversion, addressPayableConversion, explicitTypeConversion, payableConversion, intBytesConversion, contractUintConversion, functionCallOptions, globalLogFunctions, largeEnum, reservedIdentifiers, txOriginMsgSender, addressLiteralToPayable, stringEscape, uintToAddressPayable, contractToAddressPayable, chainidView, unaryNegationUint, AbiEncoderV2Removal, stackDepthReducer
pragma solidity ^0.8.1;

contract ETH_FUND {
    mapping(address => uint) public balances;
    uint public MinDeposit = 1 ether;
    Log internal TransferLog;
    uint internal lastBlock;

    constructor(address _log) {
        TransferLog = Log(_log);
    }

    function Deposit() public payable {
        if (msg.value > MinDeposit) {
            balances[msg.sender] += msg.value;
            TransferLog.AddMessage(msg.sender, msg.value, "Deposit");
            lastBlock = block.number;
        }
    }

    function CashOut(uint _am) public payable {
        if ((_am <= balances[msg.sender]) && (block.number > lastBlock)) {
            (bool _callSuccess, ) = payable(msg.sender).call{value: _am}("");
            if (_callSuccess) {
                balances[msg.sender] -= _am;
                TransferLog.AddMessage(msg.sender, _am, "CashOut");
            }
        }
    }

    receive() external payable {}
}

contract Log {
    struct Message {
        address Sender;
        string Data;
        uint Val;
        uint Time;
    }

    Message[] public History;
    Message internal LastMsg;

    function AddMessage(address _adr, uint _val, string memory _data) public {
        LastMsg.Sender = _adr;
        LastMsg.Time = block.timestamp;
        LastMsg.Val = _val;
        LastMsg.Data = _data;
        History.push(LastMsg);
    }
}