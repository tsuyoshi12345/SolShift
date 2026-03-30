// SPDX-License-Identifier: UNLICENSED
// Restored from AST - Target version: 0.8.1
// Original source: spank_chain_payment.0.7.sol
// Applied upgraders: SafeMathRemovalUpgrader, ExponentiationAssociativityUpgrader, AssertPanicUpgrader, BytesEncodingCheckUpgrader, ConstantPrecisionUpgrader, ByteToBytes1Upgrader, addressBytesConversion, addressLiteralConversion, intLiteralConversion, enumLiteralConversion, addressPayableConversion, explicitTypeConversion, payableConversion, intBytesConversion, contractUintConversion, functionCallOptions, globalLogFunctions, largeEnum, reservedIdentifiers, txOriginMsgSender, addressLiteralToPayable, stringEscape, uintToAddressPayable, contractToAddressPayable, chainidView, unaryNegationUint, AbiEncoderV2Removal, stackDepthReducer
pragma solidity ^0.8.1;

abstract contract Token {
    event Transfer(address indexed _from, address indexed _to, uint256 _value);

    event Approval(address indexed _owner, address indexed _spender, uint256 _value);

    uint256 public totalSupply;

    /// @param _owner The address from which the balance will be retrieved
    ///     @return balance The balance
    function balanceOf(address _owner) virtual public view returns (uint256 balance);

    /// @notice send `_value` token to `_to` from `msg.sender`
    ///     @param _to The address of the recipient
    ///     @param _value The amount of token to be transferred
    ///     @return success Whether the transfer was successful or not
    function transfer(address _to, uint256 _value) virtual public returns (bool success);

    /// @notice send `_value` token to `_to` from `_from` on the condition it is approved by `_from`
    ///     @param _from The address of the sender
    ///     @param _to The address of the recipient
    ///     @param _value The amount of token to be transferred
    ///     @return success Whether the transfer was successful or not
    function transferFrom(address _from, address _to, uint256 _value) virtual public returns (bool success);

    /// @notice `msg.sender` approves `_spender` to spend `_value` tokens
    ///     @param _spender The address of the account able to transfer the tokens
    ///     @param _value The amount of tokens to be approved for transfer
    ///     @return success Whether the approval was successful or not
    function approve(address _spender, uint256 _value) virtual public returns (bool success);

    /// @param _owner The address of the account owning tokens
    ///     @param _spender The address of the account able to transfer the tokens
    ///     @return remaining Amount of remaining tokens allowed to spent
    function allowance(address _owner, address _spender) virtual public view returns (uint256 remaining);
}

library ECTools {
    function recoverSigner(bytes32 _hashedMsg, string memory _sig) public pure returns (address) {
        require(_hashedMsg != 0x00);
        bytes memory prefix = "\u0019Ethereum Signed Message:\n32";
        bytes32 prefixedHash = keccak256(abi.encodePacked(prefix, _hashedMsg));
        if (bytes(_sig).length != 132) {
            return payable(0);
        }
        bytes32 r;
        bytes32 s;
        uint8 v;
        bytes memory sig = hexstrToBytes(substring(_sig, 2, 132));
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
        if (v < 27) {
            v += 27;
        }
        if ((v < 27) || (v > 28)) {
            return payable(0);
        }
        return ecrecover(prefixedHash, v, r, s);
    }

    function isSignedBy(bytes32 _hashedMsg, string memory _sig, address _addr) public pure returns (bool) {
        require(_addr != payable(0));
        return _addr == recoverSigner(_hashedMsg, _sig);
    }

    function hexstrToBytes(string memory _hexstr) public pure returns (bytes memory) {
        uint len = bytes(_hexstr).length;
        require((len % 2) == 0);
        bytes memory bstr = bytes(new string(len / 2));
        uint k = 0;
        string memory s;
        string memory r;
        for (uint i = 0; i < len; i += 2) {
            s = substring(_hexstr, i, i + 1);
            r = substring(_hexstr, i + 1, i + 2);
            uint p = (parseInt16Char(s) * 16) + parseInt16Char(r);
            bstr[k++] = uintToBytes32(p)[31];
        }
        return bstr;
    }

    function parseInt16Char(string memory _char) public pure returns (uint) {
        bytes memory bresult = bytes(_char);
        if ((uint8(bresult[0]) >= 48) && (uint8(bresult[0]) <= 57)) {
            return uint(uint8(bresult[0])) - 48;
        } else if ((uint8(bresult[0]) >= 65) && (uint8(bresult[0]) <= 70)) {
            return uint(uint8(bresult[0])) - 55;
        } else if ((uint8(bresult[0]) >= 97) && (uint8(bresult[0]) <= 102)) {
            return uint(uint8(bresult[0])) - 87;
        } else {
            revert();
        }
    }

    function uintToBytes32(uint _uint) public pure returns (bytes memory b) {
        b = new bytes(32);
        assembly {
            mstore(add(b, 32), _uint)
        }
    }

    function toEthereumSignedMessage(string memory _msg) public pure returns (bytes32) {
        uint len = bytes(_msg).length;
        require(len > 0);
        bytes memory prefix = "\u0019Ethereum Signed Message:\n";
        return keccak256(abi.encodePacked(prefix, uintToString(len), _msg));
    }

    function uintToString(uint _uint) public pure returns (string memory str) {
        uint len = 0;
        uint m = _uint + 0;
        while (m != 0) {
            len++;
            m /= 10;
        }
        bytes memory b = new bytes(len);
        uint i = len - 1;
        while (_uint != 0) {
            uint remainder = _uint % 10;
            _uint = _uint / 10;
            b[i--] = bytes1(bytes32(48 + remainder));
        }
        str = string(b);
    }

    function substring(string memory _str, uint _startIndex, uint _endIndex) public pure returns (string memory) {
        bytes memory strBytes = bytes(_str);
        require(_startIndex <= _endIndex);
        require(_startIndex >= 0);
        require(_endIndex <= strBytes.length);
        bytes memory result = new bytes(_endIndex - _startIndex);
        for (uint i = _startIndex; i < _endIndex; i++) {
            result[i - _startIndex] = strBytes[i];
        }
        return string(result);
    }
}

contract StandardToken is Token {
    mapping(address => uint256) internal balances;
    mapping(address => mapping(address => uint256)) internal allowed;

    function transfer(address _to, uint256 _value) override public returns (bool success) {
        require(balances[msg.sender] >= _value);
        balances[msg.sender] -= _value;
        balances[_to] += _value;
        emit Transfer(msg.sender, _to, _value);
        return true;
    }

    function transferFrom(address _from, address _to, uint256 _value) override public returns (bool success) {
        require((balances[_from] >= _value) && (allowed[_from][msg.sender] >= _value));
        balances[_to] += _value;
        balances[_from] -= _value;
        allowed[_from][msg.sender] -= _value;
        emit Transfer(_from, _to, _value);
        return true;
    }

    function balanceOf(address _owner) override public view returns (uint256 balance) {
        return balances[_owner];
    }

    function approve(address _spender, uint256 _value) override public returns (bool success) {
        allowed[msg.sender][_spender] = _value;
        emit Approval(msg.sender, _spender, _value);
        return true;
    }

    function allowance(address _owner, address _spender) override public view returns (uint256 remaining) {
        return allowed[_owner][_spender];
    }
}

contract HumanStandardToken is StandardToken {
    string public name;
    uint8 public decimals;
    string public symbol;
    string public version = "H0.1";

    constructor(uint256 _initialAmount, string memory _tokenName, uint8 _decimalUnits, string memory _tokenSymbol) {
        balances[msg.sender] = _initialAmount;
        totalSupply = _initialAmount;
        name = _tokenName;
        decimals = _decimalUnits;
        symbol = _tokenSymbol;
    }

    function approveAndCall(address _spender, uint256 _value, bytes memory _extraData) public returns (bool success) {
        allowed[msg.sender][_spender] = _value;
        emit Approval(msg.sender, _spender, _value);
        (bool _callSuccess, ) = _spender.call(abi.encodeWithSelector(bytes4(bytes32(keccak256("receiveApproval(address,uint256,address,bytes)"))), msg.sender, _value, payable(address(this)), _extraData));
        require(_callSuccess);
        return true;
    }
}

contract LedgerChannel {
    event DidLCOpen(bytes32 indexed channelId, address indexed partyA, address indexed partyI, uint256 ethBalanceA, address token, uint256 tokenBalanceA, uint256 LCopenTimeout);

    event DidLCJoin(bytes32 indexed channelId, uint256 ethBalanceI, uint256 tokenBalanceI);

    event DidLCDeposit(bytes32 indexed channelId, address indexed recipient, uint256 deposit, bool isToken);

    event DidLCUpdateState(bytes32 indexed channelId, uint256 sequence, uint256 numOpenVc, uint256 ethBalanceA, uint256 tokenBalanceA, uint256 ethBalanceI, uint256 tokenBalanceI, bytes32 vcRoot, uint256 updateLCtimeout);

    event DidLCClose(bytes32 indexed channelId, uint256 sequence, uint256 ethBalanceA, uint256 tokenBalanceA, uint256 ethBalanceI, uint256 tokenBalanceI);

    event DidVCInit(bytes32 indexed lcId, bytes32 indexed vcId, bytes proof, uint256 sequence, address partyA, address partyB, uint256 balanceA, uint256 balanceB);

    event DidVCSettle(bytes32 indexed lcId, bytes32 indexed vcId, uint256 updateSeq, uint256 updateBalA, uint256 updateBalB, address challenger, uint256 updateVCtimeout);

    event DidVCClose(bytes32 indexed lcId, bytes32 indexed vcId, uint256 balanceA, uint256 balanceB);

    struct Channel {
        address payable[2] partyAddresses;
        uint256[4] ethBalances;
        uint256[4] erc20Balances;
        uint256[2] initialDeposit;
        uint256 sequence;
        uint256 confirmTime;
        bytes32 VCrootHash;
        uint256 LCopenTimeout;
        uint256 updateLCtimeout;
        bool isOpen;
        bool isUpdateLCSettling;
        uint256 numOpenVC;
        HumanStandardToken token;
    }

    struct VirtualChannel {
        bool isClose;
        bool isInSettlementState;
        uint256 sequence;
        address challenger;
        uint256 updateVCtimeout;
        address partyA;
        address partyB;
        address partyI;
        uint256[2] ethBalances;
        uint256[2] erc20Balances;
        uint256[2] bond;
        HumanStandardToken token;
    }

    string public constant NAME = "Ledger Channel";
    string public constant VERSION = "0.0.1";
    uint256 public numChannels = 0;
    mapping(bytes32 => VirtualChannel) public virtualChannels;
    mapping(bytes32 => Channel) public Channels;

    function createChannel(bytes32 _lcID, address payable _partyI, uint256 _confirmTime, address _token, uint256[2] memory _balances) public payable {
        require(Channels[_lcID].partyAddresses[0] == payable(0), "Channel has already been created.");
        require(_partyI != payable(0), "No partyI address provided to LC creation");
        require((_balances[0] >= 0) && (_balances[1] >= 0), "Balances cannot be negative");
        Channels[_lcID].partyAddresses[0] = payable(msg.sender);
        Channels[_lcID].partyAddresses[1] = _partyI;
        if (_balances[0] != 0) {
            require(msg.value == _balances[0], "Eth balance does not match sent value");
            Channels[_lcID].ethBalances[0] = msg.value;
        }
        if (_balances[1] != 0) {
            Channels[_lcID].token = HumanStandardToken(_token);
            require(Channels[_lcID].token.transferFrom(msg.sender, payable(address(this)), _balances[1]), "CreateChannel: token transfer failure");
            Channels[_lcID].erc20Balances[0] = _balances[1];
        }
        Channels[_lcID].sequence = 0;
        Channels[_lcID].confirmTime = _confirmTime;
        Channels[_lcID].LCopenTimeout = block.timestamp + _confirmTime;
        Channels[_lcID].initialDeposit = _balances;
        emit DidLCOpen(_lcID, msg.sender, _partyI, _balances[0], _token, _balances[1], Channels[_lcID].LCopenTimeout);
    }

    function LCOpenTimeout(bytes32 _lcID) public {
        require((msg.sender == Channels[_lcID].partyAddresses[0]) && (Channels[_lcID].isOpen == false));
        require(block.timestamp > Channels[_lcID].LCopenTimeout);
        if (Channels[_lcID].initialDeposit[0] != 0) {
            Channels[_lcID].partyAddresses[0].transfer(Channels[_lcID].ethBalances[0]);
        }
        if (Channels[_lcID].initialDeposit[1] != 0) {
            require(Channels[_lcID].token.transfer(Channels[_lcID].partyAddresses[0], Channels[_lcID].erc20Balances[0]), "CreateChannel: token transfer failure");
        }
        emit DidLCClose(_lcID, 0, Channels[_lcID].ethBalances[0], Channels[_lcID].erc20Balances[0], 0, 0);
        delete Channels[_lcID];
    }

    function joinChannel(bytes32 _lcID, uint256[2] memory _balances) public payable {
        require(Channels[_lcID].isOpen == false);
        require(msg.sender == Channels[_lcID].partyAddresses[1]);
        if (_balances[0] != 0) {
            require(msg.value == _balances[0], "state balance does not match sent value");
            Channels[_lcID].ethBalances[1] = msg.value;
        }
        if (_balances[1] != 0) {
            require(Channels[_lcID].token.transferFrom(msg.sender, payable(address(this)), _balances[1]), "joinChannel: token transfer failure");
            Channels[_lcID].erc20Balances[1] = _balances[1];
        }
        Channels[_lcID].initialDeposit[0] += _balances[0];
        Channels[_lcID].initialDeposit[1] += _balances[1];
        Channels[_lcID].isOpen = true;
        numChannels++;
        emit DidLCJoin(_lcID, _balances[0], _balances[1]);
    }

    function deposit(bytes32 _lcID, address recipient, uint256 _balance, bool isToken) public payable {
        require(Channels[_lcID].isOpen == true, "Tried adding funds to a closed channel");
        require((recipient == Channels[_lcID].partyAddresses[0]) || (recipient == Channels[_lcID].partyAddresses[1]));
        if (Channels[_lcID].partyAddresses[0] == recipient) {
            if (isToken) {
                require(Channels[_lcID].token.transferFrom(msg.sender, payable(address(this)), _balance), "deposit: token transfer failure");
                Channels[_lcID].erc20Balances[2] += _balance;
            } else {
                require(msg.value == _balance, "state balance does not match sent value");
                Channels[_lcID].ethBalances[2] += msg.value;
            }
        }
        if (Channels[_lcID].partyAddresses[1] == recipient) {
            if (isToken) {
                require(Channels[_lcID].token.transferFrom(msg.sender, payable(address(this)), _balance), "deposit: token transfer failure");
                Channels[_lcID].erc20Balances[3] += _balance;
            } else {
                require(msg.value == _balance, "state balance does not match sent value");
                Channels[_lcID].ethBalances[3] += msg.value;
            }
        }
        emit DidLCDeposit(_lcID, recipient, _balance, isToken);
    }

    function consensusCloseChannel(bytes32 _lcID, uint256 _sequence, uint256[4] memory _balances, string memory _sigA, string memory _sigI) public {
        require(Channels[_lcID].isOpen == true);
        uint256 totalEthDeposit = (Channels[_lcID].initialDeposit[0] + Channels[_lcID].ethBalances[2]) + Channels[_lcID].ethBalances[3];
        uint256 totalTokenDeposit = (Channels[_lcID].initialDeposit[1] + Channels[_lcID].erc20Balances[2]) + Channels[_lcID].erc20Balances[3];
        require(totalEthDeposit == (_balances[0] + _balances[1]));
        require(totalTokenDeposit == (_balances[2] + _balances[3]));
        bytes32 _state = keccak256(abi.encodePacked(_lcID, true, _sequence, uint256(0), bytes32(bytes32(bytes20(uint160(0)))), Channels[_lcID].partyAddresses[0], Channels[_lcID].partyAddresses[1], _balances[0], _balances[1], _balances[2], _balances[3]));
        require(Channels[_lcID].partyAddresses[0] == ECTools.recoverSigner(_state, _sigA));
        require(Channels[_lcID].partyAddresses[1] == ECTools.recoverSigner(_state, _sigI));
        Channels[_lcID].isOpen = false;
        if ((_balances[0] != 0) || (_balances[1] != 0)) {
            Channels[_lcID].partyAddresses[0].transfer(_balances[0]);
            Channels[_lcID].partyAddresses[1].transfer(_balances[1]);
        }
        if ((_balances[2] != 0) || (_balances[3] != 0)) {
            require(Channels[_lcID].token.transfer(Channels[_lcID].partyAddresses[0], _balances[2]), "happyCloseChannel: token transfer failure");
            require(Channels[_lcID].token.transfer(Channels[_lcID].partyAddresses[1], _balances[3]), "happyCloseChannel: token transfer failure");
        }
        numChannels--;
        emit DidLCClose(_lcID, _sequence, _balances[0], _balances[1], _balances[2], _balances[3]);
    }

    function updateLCstate(bytes32 _lcID, uint256[6] memory updateParams, bytes32 _VCroot, string memory _sigA, string memory _sigI) public {
        _updateLCstateImpl(_lcID, updateParams, _VCroot, _sigA, _sigI);
    }

    function initVCstate(bytes32 _lcID, bytes32 _vcID, bytes memory _proof, address _partyA, address _partyB, uint256[2] memory _bond, uint256[4] memory _balances, string memory sigA) public {
        require(Channels[_lcID].isOpen, "LC is closed.");
        require(!virtualChannels[_vcID].isClose, "VC is closed.");
        require(Channels[_lcID].updateLCtimeout < block.timestamp, "LC timeout not over.");
        require(virtualChannels[_vcID].updateVCtimeout == 0);
        bytes32 _initState = keccak256(abi.encodePacked(_vcID, uint256(0), _partyA, _partyB, _bond[0], _bond[1], _balances[0], _balances[1], _balances[2], _balances[3]));
        require(_partyA == ECTools.recoverSigner(_initState, sigA));
        require(_isContained(_initState, _proof, Channels[_lcID].VCrootHash) == true);
        virtualChannels[_vcID].partyA = _partyA;
        virtualChannels[_vcID].partyB = _partyB;
        virtualChannels[_vcID].sequence = uint256(0);
        virtualChannels[_vcID].ethBalances[0] = _balances[0];
        virtualChannels[_vcID].ethBalances[1] = _balances[1];
        virtualChannels[_vcID].erc20Balances[0] = _balances[2];
        virtualChannels[_vcID].erc20Balances[1] = _balances[3];
        virtualChannels[_vcID].bond = _bond;
        virtualChannels[_vcID].updateVCtimeout = block.timestamp + Channels[_lcID].confirmTime;
        virtualChannels[_vcID].isInSettlementState = true;
        emit DidVCInit(_lcID, _vcID, _proof, uint256(0), _partyA, _partyB, _balances[0], _balances[1]);
    }

    function settleVC(bytes32 _lcID, bytes32 _vcID, uint256 updateSeq, address _partyA, address _partyB, uint256[4] memory updateBal, string memory sigA) public {
        require(Channels[_lcID].isOpen, "LC is closed.");
        require(!virtualChannels[_vcID].isClose, "VC is closed.");
        require(virtualChannels[_vcID].sequence < updateSeq, "VC sequence is higher than update sequence.");
        require((virtualChannels[_vcID].ethBalances[1] < updateBal[1]) && (virtualChannels[_vcID].erc20Balances[1] < updateBal[3]), "State updates may only increase recipient balance.");
        require((virtualChannels[_vcID].bond[0] == (updateBal[0] + updateBal[1])) && (virtualChannels[_vcID].bond[1] == (updateBal[2] + updateBal[3])), "Incorrect balances for bonded amount");
        require(Channels[_lcID].updateLCtimeout < block.timestamp);
        bytes32 _updateState = keccak256(abi.encodePacked(_vcID, updateSeq, _partyA, _partyB, virtualChannels[_vcID].bond[0], virtualChannels[_vcID].bond[1], updateBal[0], updateBal[1], updateBal[2], updateBal[3]));
        require(virtualChannels[_vcID].partyA == ECTools.recoverSigner(_updateState, sigA));
        virtualChannels[_vcID].challenger = msg.sender;
        virtualChannels[_vcID].sequence = updateSeq;
        virtualChannels[_vcID].ethBalances[0] = updateBal[0];
        virtualChannels[_vcID].ethBalances[1] = updateBal[1];
        virtualChannels[_vcID].erc20Balances[0] = updateBal[2];
        virtualChannels[_vcID].erc20Balances[1] = updateBal[3];
        virtualChannels[_vcID].updateVCtimeout = block.timestamp + Channels[_lcID].confirmTime;
        emit DidVCSettle(_lcID, _vcID, updateSeq, updateBal[0], updateBal[1], msg.sender, virtualChannels[_vcID].updateVCtimeout);
    }

    function closeVirtualChannel(bytes32 _lcID, bytes32 _vcID) public {
        require(Channels[_lcID].isOpen, "LC is closed.");
        require(virtualChannels[_vcID].isInSettlementState, "VC is not in settlement state.");
        require(virtualChannels[_vcID].updateVCtimeout < block.timestamp, "Update vc timeout has not elapsed.");
        require(!virtualChannels[_vcID].isClose, "VC is already closed");
        Channels[_lcID].numOpenVC--;
        virtualChannels[_vcID].isClose = true;
        if (virtualChannels[_vcID].partyA == Channels[_lcID].partyAddresses[0]) {
            Channels[_lcID].ethBalances[0] += virtualChannels[_vcID].ethBalances[0];
            Channels[_lcID].ethBalances[1] += virtualChannels[_vcID].ethBalances[1];
            Channels[_lcID].erc20Balances[0] += virtualChannels[_vcID].erc20Balances[0];
            Channels[_lcID].erc20Balances[1] += virtualChannels[_vcID].erc20Balances[1];
        } else if (virtualChannels[_vcID].partyB == Channels[_lcID].partyAddresses[0]) {
            Channels[_lcID].ethBalances[0] += virtualChannels[_vcID].ethBalances[1];
            Channels[_lcID].ethBalances[1] += virtualChannels[_vcID].ethBalances[0];
            Channels[_lcID].erc20Balances[0] += virtualChannels[_vcID].erc20Balances[1];
            Channels[_lcID].erc20Balances[1] += virtualChannels[_vcID].erc20Balances[0];
        }
        emit DidVCClose(_lcID, _vcID, virtualChannels[_vcID].erc20Balances[0], virtualChannels[_vcID].erc20Balances[1]);
    }

    function byzantineCloseChannel(bytes32 _lcID) public {
        Channel storage channel = Channels[_lcID];
        require(channel.isOpen, "Channel is not open");
        require(channel.isUpdateLCSettling == true);
        require(channel.numOpenVC == 0);
        require(channel.updateLCtimeout < block.timestamp, "LC timeout over.");
        uint256 totalEthDeposit = (channel.initialDeposit[0] + channel.ethBalances[2]) + channel.ethBalances[3];
        uint256 totalTokenDeposit = (channel.initialDeposit[1] + channel.erc20Balances[2]) + channel.erc20Balances[3];
        uint256 possibleTotalEthBeforeDeposit = channel.ethBalances[0] + channel.ethBalances[1];
        uint256 possibleTotalTokenBeforeDeposit = channel.erc20Balances[0] + channel.erc20Balances[1];
        if (possibleTotalEthBeforeDeposit < totalEthDeposit) {
            channel.ethBalances[0] += channel.ethBalances[2];
            channel.ethBalances[1] += channel.ethBalances[3];
        } else {
            require(possibleTotalEthBeforeDeposit == totalEthDeposit);
        }
        if (possibleTotalTokenBeforeDeposit < totalTokenDeposit) {
            channel.erc20Balances[0] += channel.erc20Balances[2];
            channel.erc20Balances[1] += channel.erc20Balances[3];
        } else {
            require(possibleTotalTokenBeforeDeposit == totalTokenDeposit);
        }
        uint256 ethbalanceA = channel.ethBalances[0];
        uint256 ethbalanceI = channel.ethBalances[1];
        uint256 tokenbalanceA = channel.erc20Balances[0];
        uint256 tokenbalanceI = channel.erc20Balances[1];
        channel.ethBalances[0] = 0;
        channel.ethBalances[1] = 0;
        channel.erc20Balances[0] = 0;
        channel.erc20Balances[1] = 0;
        if ((ethbalanceA != 0) || (ethbalanceI != 0)) {
            channel.partyAddresses[0].transfer(ethbalanceA);
            channel.partyAddresses[1].transfer(ethbalanceI);
        }
        if ((tokenbalanceA != 0) || (tokenbalanceI != 0)) {
            require(channel.token.transfer(channel.partyAddresses[0], tokenbalanceA), "byzantineCloseChannel: token transfer failure");
            require(channel.token.transfer(channel.partyAddresses[1], tokenbalanceI), "byzantineCloseChannel: token transfer failure");
        }
        channel.isOpen = false;
        numChannels--;
        emit DidLCClose(_lcID, channel.sequence, ethbalanceA, ethbalanceI, tokenbalanceA, tokenbalanceI);
    }

    function _isContained(bytes32 _hash, bytes memory _proof, bytes32 _root) internal pure returns (bool) {
        bytes32 cursor = _hash;
        bytes32 proofElem;
        for (uint256 i = 64; i <= _proof.length; i += 32) {
            assembly {
                proofElem := mload(add(_proof, i))
            }
            if (cursor < proofElem) {
                cursor = keccak256(abi.encodePacked(cursor, proofElem));
            } else {
                cursor = keccak256(abi.encodePacked(proofElem, cursor));
            }
        }
        return cursor == _root;
    }

    function getChannel(bytes32 id) public view returns (address payable[2] memory, uint256[4] memory, uint256[4] memory, uint256[2] memory, uint256, uint256, bytes32, uint256, uint256, bool, bool, uint256) {
        return _getChannelImpl(id);
    }

    function getVirtualChannel(bytes32 id) public view returns (bool, bool, uint256, address, uint256, address, address, address, uint256[2] memory, uint256[2] memory, uint256[2] memory) {
        return _getVirtualChannelImpl(id);
    }

    function _updateLCstateImpl(bytes32 _lcID, uint256[6] memory updateParams, bytes32 _VCroot, string memory _sigA, string memory _sigI) internal {
        Channel storage channel = Channels[_lcID];
        require(channel.isOpen);
        require(channel.sequence < updateParams[0]);
        require((channel.ethBalances[0] + channel.ethBalances[1]) >= (updateParams[2] + updateParams[3]));
        require((channel.erc20Balances[0] + channel.erc20Balances[1]) >= (updateParams[4] + updateParams[5]));
        if (channel.isUpdateLCSettling == true) {
            require(channel.updateLCtimeout > block.timestamp);
        }
        bytes32 _state = keccak256(abi.encodePacked(_lcID, false, updateParams[0], updateParams[1], _VCroot, channel.partyAddresses[0], channel.partyAddresses[1], updateParams[2], updateParams[3], updateParams[4], updateParams[5]));
        require(channel.partyAddresses[0] == ECTools.recoverSigner(_state, _sigA));
        require(channel.partyAddresses[1] == ECTools.recoverSigner(_state, _sigI));
        channel.sequence = updateParams[0];
        channel.numOpenVC = updateParams[1];
        channel.ethBalances[0] = updateParams[2];
        channel.ethBalances[1] = updateParams[3];
        channel.erc20Balances[0] = updateParams[4];
        channel.erc20Balances[1] = updateParams[5];
        channel.VCrootHash = _VCroot;
        channel.isUpdateLCSettling = true;
        channel.updateLCtimeout = block.timestamp + channel.confirmTime;
        emit DidLCUpdateState(_lcID, updateParams[0], updateParams[1], updateParams[2], updateParams[3], updateParams[4], updateParams[5], _VCroot, channel.updateLCtimeout);
    }

    function _getChannelImpl(bytes32 id) internal view returns (address payable[2] memory, uint256[4] memory, uint256[4] memory, uint256[2] memory, uint256, uint256, bytes32, uint256, uint256, bool, bool, uint256) {
        Channel memory channel = Channels[id];
        return (channel.partyAddresses, channel.ethBalances, channel.erc20Balances, channel.initialDeposit, channel.sequence, channel.confirmTime, channel.VCrootHash, channel.LCopenTimeout, channel.updateLCtimeout, channel.isOpen, channel.isUpdateLCSettling, channel.numOpenVC);
    }

    function _getVirtualChannelImpl(bytes32 id) internal view returns (bool, bool, uint256, address, uint256, address, address, address, uint256[2] memory, uint256[2] memory, uint256[2] memory) {
        VirtualChannel memory virtualChannel = virtualChannels[id];
        return (virtualChannel.isClose, virtualChannel.isInSettlementState, virtualChannel.sequence, virtualChannel.challenger, virtualChannel.updateVCtimeout, virtualChannel.partyA, virtualChannel.partyB, virtualChannel.partyI, virtualChannel.ethBalances, virtualChannel.erc20Balances, virtualChannel.bond);
    }

    receive() external payable {}

}