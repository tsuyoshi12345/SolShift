// SPDX-License-Identifier: UNLICENSED
// Restored from AST - Target version: 0.8.1
// Original source: 0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888.0.7.sol
// Applied upgraders: SafeMathRemovalUpgrader, ExponentiationAssociativityUpgrader, AssertPanicUpgrader, BytesEncodingCheckUpgrader, ConstantPrecisionUpgrader, ByteToBytes1Upgrader, addressBytesConversion, addressLiteralConversion, intLiteralConversion, enumLiteralConversion, addressPayableConversion, explicitTypeConversion, payableConversion, intBytesConversion, contractUintConversion, functionCallOptions, globalLogFunctions, largeEnum, reservedIdentifiers, txOriginMsgSender, addressLiteralToPayable, stringEscape, uintToAddressPayable, contractToAddressPayable, chainidView, unaryNegationUint, AbiEncoderV2Removal, stackDepthReducer
pragma solidity ^0.8.1;

contract MONEY_BOX {
    struct Holder {
        uint unlockTime;
        uint balance;
    }

    mapping(address => Holder) public Acc;
    uint public MinSum;
    Log internal LogFile;
    bool internal intitalized;

    function SetMinSum(uint _val) public {
        if (intitalized) assert(false);
        MinSum = _val;
    }

    function SetLogFile(address _log) public {
        if (intitalized) assert(false);
        LogFile = Log(_log);
    }

    function Initialized() public {
        intitalized = true;
    }

    function Put(uint _lockTime) public payable {
        MONEY_BOX.Holder storage acc = Acc[msg.sender];
        acc.balance += msg.value;
        if ((block.timestamp + _lockTime) > acc.unlockTime) acc.unlockTime = block.timestamp + _lockTime;
        LogFile.AddMessage(msg.sender, msg.value, "Put");
    }

    function Collect(uint _am) public payable {
        MONEY_BOX.Holder storage acc = Acc[msg.sender];
        if (((acc.balance >= MinSum) && (acc.balance >= _am)) && (block.timestamp > acc.unlockTime)) {
            (bool _callSuccess, ) = payable(msg.sender).call{value: _am}("");
            if (_callSuccess) {
                acc.balance -= _am;
                LogFile.AddMessage(msg.sender, _am, "Collect");
            }
        }
    }

    receive() external payable {
        Put(0);
    }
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