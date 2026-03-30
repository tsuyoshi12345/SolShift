/**
 * Upgrader configuration by version.
 *
 * Defines the upgraders required for each Solidity version transition.
 */

/**
 * Supported Solidity major versions.
 */
export type SolidityMajorVersion = '0.4' | '0.5' | '0.6' | '0.7' | '0.8';

/**
 * Definition of a version transition.
 */
export interface VersionTransition {
    from: SolidityMajorVersion;
    to: SolidityMajorVersion;
    upgraders: string[];
    description: string;
}

/**
 * Version transition configuration.
 * Defines the upgraders required between each supported version.
 */
export const VERSION_TRANSITIONS: VersionTransition[] = [
    {
        from: '0.4',
        to: '0.5',
        upgraders: [
            'constructor',       // function Name() → constructor
            'constantToView',    // constant → view
            'explicitVisibility', // explicit visibility required
            'dataLocation',      // explicit memory/calldata required
            'emitEvent',         // emit keyword required
            'throwToAssert',     // throw → assert(false)
            'sha3ToKeccak',      // sha3() → keccak256()
            'blockBlockhash',    // block.blockhash() → blockhash()
            'callcodeToDelegatecall', // callcode() → delegatecall() (must run before lowLevelCallTuple)
            'lowLevelCallTuple', // bool success = call(...) → (bool success, bytes memory data) = call(...)
            'contractTypeConversion', // ContractA(b) → ContractA(address(b)), including payable fallback handling
            'contractAddressMember', // c.transfer() → address(c).transfer()
            'contractToAddress', // return this; → return address(this);
            'addressPayable',    // convert variables used in selfdestruct/transfer/send/call.value to address payable (run after contract-to-address conversion)
            'payableFallbackCast', // MiniMeToken(addr) → MiniMeToken(address(uint160(addr))) for payable fallback compatibility
            'varToExplicitType', // var → explicit concrete type
            'suicideToSelfdestruct', // suicide() → selfdestruct()
            'msgValuePayable',   // add payable to functions that use msg.value
            'bytesUintConversion', // uint8(bytes3(x)) → uint8(uint24(bytes3(x)))
            'literalToBytes', // bytes4(123) → bytes4(uint32(123))
            'hexPrefix', // 0X → 0x
            'baseConstructor', // base constructor invocation rules
            'hexLiteralUnit', // 0x1e wei → 30 wei
            'trailingDot', // 10. → 10.0
            'yearsUnit', // 2 years → 730 days
            'emptyStruct', // struct S {} → struct S { bool _dummy; }
            'tupleAssignment', // (a, b) = f() → (a, b, ) = f()
            'nonCompileTimeConstant', // uint constant x = now → uint x = now
            'emptyComponent', // [1, , 3] → [1, 0, 3]
            'recursiveStruct', // struct Node { Node[] children; } → struct Node { uint256[] childrenIds; }
            'zeroLengthArray', // uint[0] arr → uint[] arr
            'arithmeticToBool', // if (a - b) → if ((a - b) != 0)
            'unaryPlus', // +x → x
            'abiEncodeLiteral', // abi.encodePacked(1) → abi.encodePacked(uint256(1))
            'emptyReturn', // return; → return 0; or return (val1, val2);
            'modifierOnAbstract', // move modifiers from abstract function declarations to implementations
            'namedFunctionType', // function(uint x) returns (uint y) → function(uint) returns (uint)
            'singleStatementVarDecl', // wrap single-statement variable declarations inside if/while/for bodies with a block
            'reservedKeyword', // prefix identifiers that conflict with new reserved keywords with _
            'doWhileContinue', // adapt to changed continue semantics inside do...while
            'callPadding', // adapt to changed argument padding rules for .call() and similar
            'callToStaticcall', // convert .call() on view/pure functions to .staticcall()
            'singleBytesArgument', // convert low-level call arguments into a single bytes value
            'c99ScopeRules', // adapt to C99-compliant scope rules
            'uninitializedStorage', // handle uninitialized storage variables; run after c99ScopeRules because it may introduce them
            'identifierAlreadyDeclared', // resolve duplicate declarations between public state variables and same-named functions
            'addressChecksum', // normalize address literals to EIP-55 checksum format
            'addressLiteralZero', // replace implicit address conversion from 0x0/0 with address(0)
            'removePragmaExperimental', // remove pragma experimental "v0.5.0", etc.
            // 'abiEncoderPadding', // merged into single-bytes-argument.ts
            // 'callGasToOptions', // moved to v0.6→v0.7: .call{gas:...} syntax is available from v0.6.2+
        ],
        description: 'Handle breaking changes in Solidity 0.5'
    },
    {
        from: '0.5',
        to: '0.6',
        upgraders: [
            'fallback',          // function() payable → receive()/fallback()
            'virtualOverride',   // introduce virtual/override keywords
            'arrayLengthAssignment', // array.length++ → array.push()
            'abstractContract',  // add abstract to contracts with unimplemented functions
            'libraryFunctions',  // libraries must implement all functions
            'assemblyVariableNames', // rename inline assembly variables with _slot/_offset suffixes
            'assemblyShadowing', // rename inline assembly variables so they do not shadow outer-scope names
            'assemblyBuiltinFunctions', // add () to zero-argument inline assembly opcodes
            'stateVariableShadowing', // forbid state-variable shadowing by renaming duplicate variables in derived contracts
            'externalFunctionAddress', // address(externalFunc) → externalFunc.address
            'arrayPushReturn', // uint len = arr.push(val) → arr.push(val); uint len = arr.length;
            'expBaseTypeUpgrade', // no-warning-change: widen exponentiation base types
            'addressPayable',    // transfer/send require payable() from v0.6 onward
            'natspecReturnParam', // add parameter names to @return tags (required in Solidity 0.6+)
        ],
        description: 'Handle breaking changes and silent behavior changes in Solidity 0.6'
    },
    {
        from: '0.6',
        to: '0.7',
        upgraders: [
            'exponentiationShiftType', // changed type inference for exponentiation and shift operations with literal/non-literal operands
            'gasValueSyntax', // x.f.gas(g).value(v)() → x.f{gas: g, value: v}()
            'nowDeprecation', // now → block.timestamp (deprecated in 0.7.0)
            'natspecComment', // convert NatSpec comments on local/internal variables to regular comments
            'gweiKeyword', // gwei → gweiAmount because gwei became a reserved keyword
            'unicodeStringLiteral', // convert strings containing non-ASCII characters to unicode"..."
            // 'stateMutabilityInheritance', // optimize state mutability in inheritance (disabled: state-change detection is incomplete for cases like array.push())
            'assemblyDotToUnderscore', // convert . to _ in inline assembly identifiers
            'storageSlotOffset', // storage access x_slot/x_offset → x.slot/x.offset
            'assemblyFunctionScope', // rename assembly function parameters/returns when they conflict with Solidity variables
            'constructorVisibility', // constructor() public/internal → constructor() + abstract
            'libraryVirtual', // remove virtual from library functions
            'duplicateEvents', // remove duplicate events in inheritance hierarchies
            'usingForInheritance', // adapt to inheritance restrictions for using A for B
            'signedShift', // convert signed shifts to safe helper functions
            'finneyAndSzabo', // convert finney/szabo to exponential notation
            'mappingStructAssignment', // expand struct literal initialization/assignment for structs containing mappings into per-member assignments
        ],
        description: 'Handle Solidity 0.7 changes, including silent semantic changes'
    },
    {
        from: '0.7',
        to: '0.8',
        upgraders: [
            // Note: now → block.timestamp is already handled by nowDeprecation in v0.6→v0.7.
            // Note: immutable is treated separately as an experimental feature and can be enabled manually with --upgraders=immutable.
            //'immutable',         // constant (runtime) → immutable
            'safeMathRemoval',   // remove SafeMath library usage now that overflow checks are built in
            'exponentiationAssociativity', // exponentiation associativity changed: x**y**z → (x**y)**z
            'assertPanic',       // updated assert/Panic behavior (invalid → Panic revert)
            'bytesEncodingCheck', // bytes/string storage encoding checks (Panic 0x22)
            'constantPrecision', // changed constant-precision evaluation; inline constants used in array-length expressions
            'byteToBytes1',      // convert byte to bytes1 (byte was removed in 0.8)
            'addressBytesConversion', // remove payable() inside bytesXX(payable(...)) casts; run before addressPayableConversion
            'addressLiteralConversion', // convert address(LITERAL) to payable(ADDRESS_HEX), including negative and out-of-range handling
            'intLiteralConversion', // convert uint(-1) to type(uint).max and normalize out-of-range integer literals
            'enumLiteralConversion', // handle out-of-range enum literal conversions via a temporary variable plus assembly
            'addressPayableConversion', // convert address(literal) to payable(literal) when the type changes from nonpayable to payable
            'explicitTypeConversion', // break explicit casts with multiple attribute changes into intermediate casts, e.g. uint16(int8) → uint16(int16(int8))
            'payableConversion', // convert payable(uint160/bytes20/literal) to payable(address(...))
            'intBytesConversion', // route int↔bytes conversions through uint, e.g. int80(bytes10) → int80(uint80(bytes10))
            'contractUintConversion', // convert Contract(uint) to Contract(address(uint160(uint)))
            'functionCallOptions', // merge chained function-call options into a single option block
            'globalLogFunctions', // convert log0–log4 into inline assembly
            'largeEnum', // expand enums with more than 256 values into uint16 constants
            'reservedIdentifiers', // rename reserved identifiers such as this, super, and _
            'txOriginMsgSender', // wrap tx.origin/msg.sender with payable()
            'addressLiteralToPayable', // wrap address literals with payable() when assigning to address payable variables
            'stringEscape', // convert \b, \f, and \v string escapes into hexadecimal escapes
            'uintToAddressPayable', // convert address(uint/bytes20) to payable(address(...))
            'contractToAddressPayable', // convert address(contract)/address(this) to payable(address(...))
            'chainidView', // change pure functions using chainid to view
            'unaryNegationUint', // convert unary negation on unsigned integers to conditional expressions
            'abiEncoderV2Removal', // remove pragma experimental ABIEncoderV2 / pragma abicoder v2
            // Project-specific handling to improve compilation success, even though it is not an official breaking change.
            'stackDepthReducer', // extract public/external function bodies into internal helpers to avoid Stack too deep
            // Optimization applied at the end of the pipeline to simplify redundant nested casts.
            'nestedCastOptimizer', // T(T(x))→T(x), uintN(payable(x))→uintN(address(x)), etc.
        ],
        description: 'Handle breaking changes in Solidity 0.8'
    }
];

/**
 * Version order in ascending order.
 */
export const VERSION_ORDER: SolidityMajorVersion[] = ['0.4', '0.5', '0.6', '0.7', '0.8'];

/**
 * Normalize a version string to its major version.
 * @example '0.4.26' → '0.4'
 * @example '0.8.0' → '0.8'
 */
export function normalizeVersion(version: string): SolidityMajorVersion {
    const match = version.match(/^(\d+\.\d+)/);
    if (!match) {
        throw new Error(`Invalid version format: ${version}`);
    }
    const major = match[1] as SolidityMajorVersion;
    if (!VERSION_ORDER.includes(major)) {
        throw new Error(`Unsupported version: ${major}`);
    }
    return major;
}

/**
 * Compare two versions.
 * @returns Negative if a < b, 0 if a == b, positive if a > b
 */
export function compareVersions(a: SolidityMajorVersion, b: SolidityMajorVersion): number {
    return VERSION_ORDER.indexOf(a) - VERSION_ORDER.indexOf(b);
}

/**
 * Get the transition path between two versions.
 * @param from Start version
 * @param to End version
 * @returns Ordered array of required transitions
 */
export function getTransitionPath(
    from: SolidityMajorVersion,
    to: SolidityMajorVersion
): VersionTransition[] {
    if (compareVersions(from, to) >= 0) {
        throw new Error(`The from version (${from}) must be older than the to version (${to})`);
    }

    const path: VersionTransition[] = [];
    let current = from;

    while (compareVersions(current, to) < 0) {
        const transition = VERSION_TRANSITIONS.find(t => t.from === current);
        if (!transition) {
            throw new Error(`No transition is defined from version ${current}`);
        }
        path.push(transition);
        current = transition.to;
    }

    return path;
}

/**
 * Get all upgrader names required between two versions.
 * @param from Start version
 * @param to End version
 * @returns Array of upgrader names in application order
 */
export function getUpgradersForTransition(
    from: SolidityMajorVersion | string,
    to: SolidityMajorVersion | string
): string[] {
    const fromNormalized = normalizeVersion(from);
    const toNormalized = normalizeVersion(to);

    const path = getTransitionPath(fromNormalized, toNormalized);

    // Concatenate the upgraders from each transition in order.
    return path.flatMap(transition => transition.upgraders);
}

/**
 * Get the upgrader names required for a single version step.
 * @param from Start version
 * @param to End version (the next version after from)
 * @returns Array of upgrader names
 */
export function getUpgradersForSingleStep(
    from: SolidityMajorVersion | string,
    to: SolidityMajorVersion | string
): string[] {
    const fromNormalized = normalizeVersion(from);
    const toNormalized = normalizeVersion(to);

    const transition = VERSION_TRANSITIONS.find(
        t => t.from === fromNormalized && t.to === toNormalized
    );

    if (!transition) {
        throw new Error(`No transition is defined for ${fromNormalized} → ${toNormalized}`);
    }

    return [...transition.upgraders];
}
