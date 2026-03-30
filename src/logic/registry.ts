/**
 * Upgrader registry.
 * Manages all available built-in upgraders.
 */
import { BaseASTUpgrader, PostprocessorList } from './base';

// v0.4 → v0.5 upgraders (new folder structure)
// Changelog changes not listed in the official Solidity v0.5.0 breaking changes document.
import { EmitEventUpgrader } from './v0.4-to-v0.5/changelog/emit-event';
import { IdentifierAlreadyDeclaredUpgrader } from './v0.4-to-v0.5/changelog/identifier-already-declared';
import { AddressChecksumUpgrader } from './v0.4-to-v0.5/changelog/address-checksum';
import { RemovePragmaExperimentalUpgrader } from './v0.4-to-v0.5/changelog/remove-pragma-experimental';
import { AddressLiteralZeroUpgrader } from './v0.4-to-v0.5/deprecated/conversion/address-literal-zero';

// Changes documented in the official Solidity v0.5.0 breaking changes.
// Explicit requirements.
import { ExplicitVisibilityUpgrader } from './v0.4-to-v0.5/explicit-requirements/explicit-visibility';
import { DataLocationUpgrader } from './v0.4-to-v0.5/explicit-requirements/data-location';
import { ContractAddressMemberUpgrader } from './v0.4-to-v0.5/explicit-requirements/contract-address-member';
import { ContractToAddressUpgrader } from './v0.4-to-v0.5/explicit-requirements/contract-to-address';
import { ContractTypeConversionUpgrader } from './v0.4-to-v0.5/explicit-requirements/contract-type-conversion';
import { AddressPayableUpgrader } from './v0.4-to-v0.5/explicit-requirements/address-payable';
import { PayableFallbackCastUpgrader } from './v0.4-to-v0.5/explicit-requirements/payable-fallback-cast';
import { BytesUintConversionUpgrader } from './v0.4-to-v0.5/explicit-requirements/bytes-uint-conversion';
import { MsgValuePayableUpgrader } from './v0.4-to-v0.5/explicit-requirements/msg-value-payable';

// Deprecated features - constructors
import { ConstructorUpgrader } from './v0.4-to-v0.5/deprecated/constructor/constructor';
import { BaseConstructorUpgrader } from './v0.4-to-v0.5/deprecated/constructor/base-constructor';

// Deprecated features - functions
import { CallcodeToDelegatecallUpgrader } from './v0.4-to-v0.5/deprecated/functions/callcode-to-delegatecall';
import { SuicideToSelfdestructUpgrader } from './v0.4-to-v0.5/deprecated/functions/suicide-to-selfdestruct';
import { Sha3ToKeccakUpgrader } from './v0.4-to-v0.5/deprecated/functions/sha3-to-keccak';
import { ThrowToAssertUpgrader } from './v0.4-to-v0.5/deprecated/functions/throw-to-assert';
import { BlockBlockhashUpgrader } from './v0.4-to-v0.5/deprecated/functions/block-blockhash';

// Deprecated features - conversions
import { LiteralToBytesUpgrader } from './v0.4-to-v0.5/deprecated/conversion/literal-to-bytes';

// Deprecated features - literals and suffixes
import { HexPrefixUpgrader } from './v0.4-to-v0.5/deprecated/literals/hex-prefix';
import { HexLiteralUnitUpgrader } from './v0.4-to-v0.5/deprecated/literals/hex-literal-unit';
import { TrailingDotUpgrader } from './v0.4-to-v0.5/deprecated/literals/trailing-dot';
import { YearsUnitUpgrader } from './v0.4-to-v0.5/deprecated/literals/years-unit';

// Deprecated features - variables
import { EmptyStructUpgrader } from './v0.4-to-v0.5/deprecated/variables/empty-struct';
import { VarToExplicitTypeUpgrader } from './v0.4-to-v0.5/deprecated/variables/var-to-explicit-type';
import { TupleAssignmentUpgrader } from './v0.4-to-v0.5/deprecated/variables/tuple-assignment';
import { NonCompileTimeConstantUpgrader } from './v0.4-to-v0.5/deprecated/variables/non-compile-time-constant';
import { UninitializedStorageUpgrader } from './v0.4-to-v0.5/deprecated/variables/uninitialized-storage';
import { EmptyComponentUpgrader } from './v0.4-to-v0.5/deprecated/variables/empty-component';
import { RecursiveStructUpgrader } from './v0.4-to-v0.5/deprecated/variables/recursive-struct';
import { ZeroLengthArrayUpgrader } from './v0.4-to-v0.5/deprecated/variables/zero-length-array';

// Deprecated features - syntax
import { ConstantToViewUpgrader } from './v0.4-to-v0.5/deprecated/syntax/constant-to-view';
import { ArithmeticToBoolUpgrader } from './v0.4-to-v0.5/deprecated/syntax/arithmetic-to-bool';
import { UnaryPlusUpgrader } from './v0.4-to-v0.5/deprecated/syntax/unary-plus';
import { AbiEncodeLiteralUpgrader } from './v0.4-to-v0.5/deprecated/syntax/abi-encode-literal';
import { EmptyReturnUpgrader } from './v0.4-to-v0.5/deprecated/syntax/empty-return';
import { ModifierOnAbstractUpgrader } from './v0.4-to-v0.5/deprecated/syntax/modifier-on-abstract';
import { NamedFunctionTypeUpgrader } from './v0.4-to-v0.5/deprecated/syntax/named-function-type';
import { SingleStatementVarDeclUpgrader } from './v0.4-to-v0.5/deprecated/syntax/single-statement-var-decl';
import { ReservedKeywordUpgrader } from './v0.4-to-v0.5/deprecated/syntax/reserved-keyword';

// Semantic changes
import { SignedShiftToDivisionUpgrader } from './v0.4-to-v0.5/semantic/signed-shift-to-division';
import { DoWhileContinueUpgrader } from './v0.4-to-v0.5/semantic/do-while-continue';
import { CallPaddingUpgrader } from './v0.4-to-v0.5/semantic/call-padding';
import { CallToStaticcallUpgrader } from './v0.4-to-v0.5/semantic/call-to-staticcall';
// import { AbiEncoderPaddingUpgrader } from './v0.4-to-v0.5/semantic/abi-encoder-padding';  // merged into single-bytes-argument.ts
import { CallGasToOptionsUpgrader } from './v0.4-to-v0.5/semantic/call-gas-to-options';

// Semantic and syntax changes
import { SingleBytesArgumentUpgrader } from './v0.4-to-v0.5/semantic-and-syntax/single-bytes-argument';
import { C99ScopeRulesUpgrader } from './v0.4-to-v0.5/semantic-and-syntax/c99-scope-rules';
import { LowLevelCallTupleUpgrader } from './v0.4-to-v0.5/semantic-and-syntax/lowlevel-call-tuple';

// v0.5 → v0.6 upgraders
import { FallbackUpgrader } from './v0.5-to-v0.6/semantic-and-syntax/fallback';
import { VirtualOverrideUpgrader } from './v0.5-to-v0.6/explicit-requirements/virtual-override';
import { ArrayLengthAssignmentUpgrader } from './v0.5-to-v0.6/explicit-requirements/array-length-assignment';
import { AbstractContractUpgrader } from './v0.5-to-v0.6/explicit-requirements/abstract-contract';
import { LibraryFunctionsUpgrader } from './v0.5-to-v0.6/explicit-requirements/library-functions';
import { AssemblyVariableNamesUpgrader } from './v0.5-to-v0.6/explicit-requirements/assembly-variable-names';
import { AssemblyShadowingUpgrader } from './v0.5-to-v0.6/explicit-requirements/assembly-shadowing';
import { AssemblyBuiltinFunctionsUpgrader } from './v0.5-to-v0.6/explicit-requirements/assembly-builtin-functions';
import { StateVariableShadowingUpgrader } from './v0.5-to-v0.6/explicit-requirements/state-variable-shadowing';
import { ExternalFunctionAddressUpgrader } from './v0.5-to-v0.6/semantic-and-syntax/external-function-address';
import { ArrayPushReturnUpgrader } from './v0.5-to-v0.6/semantic-and-syntax/array-push-return';
import { ExponentiationBaseTypeUpgrader } from './v0.5-to-v0.6/no-warning-change/exp-base-type-upgrade';
import { NatSpecReturnParamUpgrader } from './v0.5-to-v0.6/new-features/natspec-return-param';

// v0.6 → v0.7 upgraders
import { ExponentiationShiftTypeUpgrader } from './v0.6-to-v0.7/silent-semantic-changes/exponentiation-shift-type';
import { GasValueSyntaxUpgrader } from './v0.6-to-v0.7/syntax-changes/gas-value-syntax';
import { NowDeprecationUpgrader } from './v0.6-to-v0.7/syntax-changes/now-deprecation';
import { NatSpecCommentUpgrader } from './v0.6-to-v0.7/syntax-changes/natspec-comment';
import { GweiKeywordUpgrader } from './v0.6-to-v0.7/syntax-changes/gwei-keyword';
import { UnicodeStringLiteralUpgrader } from './v0.6-to-v0.7/syntax-changes/unicode-string-literal';
import { StateMutabilityInheritanceUpgrader } from './v0.6-to-v0.7/syntax-changes/state-mutability-inheritance';
import { AssemblyDotToUnderscoreUpgrader, StorageSlotOffsetUpgrader, AssemblyFunctionScopeUpgrader } from './v0.6-to-v0.7/inline-assembly';
import { ConstructorVisibilityUpgrader, LibraryVirtualUpgrader, DuplicateEventsUpgrader, UsingForInheritanceUpgrader } from './v0.6-to-v0.7/removal-of-unused-unsafe/functions-and-events';
import { SignedShiftUpgrader, FinneyAndSzaboUpgrader } from './v0.6-to-v0.7/removal-of-unused-unsafe/expressions';
import { MappingStructAssignmentUpgrader } from './v0.6-to-v0.7/removal-of-unused-unsafe/mappings-outside-storage/mapping-struct-assignment';
// ImmutableUpgrader is placed under v0.6-to-v0.7 because immutable was introduced in Solidity 0.6.5.
import { ImmutableUpgrader } from './v0.6-to-v0.7/non-breaking-enhancements/immutable';

// v0.7 → v0.8 upgraders
import { SafeMathRemovalUpgrader } from './v0.7-to-v0.8/silent-semantic-changes/safe-math-removal';
import { ExponentiationAssociativityUpgrader } from './v0.7-to-v0.8/silent-semantic-changes/exponentiation-associativity';
import { AssertPanicUpgrader } from './v0.7-to-v0.8/silent-semantic-changes/assert-and-panic';
import { BytesEncodingCheckUpgrader } from './v0.7-to-v0.8/silent-semantic-changes/bytes-encoding-check';
import { ConstantPrecisionUpgrader } from './v0.7-to-v0.8/silent-semantic-changes/constant-precision';
import { ByteToBytes1Upgrader } from './v0.7-to-v0.8/silent-semantic-changes/byte-to-bytes1';

// v0.7 → v0.8 upgraders (new restrictions)
import { AddressLiteralConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/literal-conversion/address-literal-conversion';
import { IntLiteralConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/literal-conversion/int-literal-conversion';
import { EnumLiteralConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/literal-conversion/enum-literal-conversion';
import { AddressPayableConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/literal-conversion/address-payable-conversion';
import { ExplicitTypeConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/explicit-conversion/explicit-type-conversion';
import { PayableConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/explicit-conversion/payable-conversion';
import { IntBytesConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/explicit-conversion/int-bytes-conversion';
import { ContractUintConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/explicit-conversion/contract-uint-conversion';
import { AddressBytesConversionUpgrader } from './v0.7-to-v0.8/new-restrictions/explicit-conversion/address-bytes-conversion';
import { FunctionCallOptionsUpgrader } from './v0.7-to-v0.8/new-restrictions/function-call-options';
import { GlobalLogFunctionsUpgrader } from './v0.7-to-v0.8/new-restrictions/global-log-functions';
import { LargeEnumUpgrader } from './v0.7-to-v0.8/new-restrictions/large-enum';
import { ReservedIdentifiersUpgrader } from './v0.7-to-v0.8/new-restrictions/reserved-identifiers';
import { TxOriginMsgSenderUpgrader } from './v0.7-to-v0.8/new-restrictions/tx-origin-msg-sender';
import { StringEscapeUpgrader } from './v0.7-to-v0.8/new-restrictions/string-escape';
import { UintToAddressPayableUpgrader, ContractToAddressPayableUpgrader } from './v0.7-to-v0.8/new-restrictions/address-payable-conversion';
import { AddressLiteralToPayableUpgrader } from './v0.7-to-v0.8/new-restrictions/address-literal-to-payable';
import { ChainidViewUpgrader } from './v0.7-to-v0.8/new-restrictions/chainid-view';
import { UnaryNegationUintUpgrader } from './v0.7-to-v0.8/new-restrictions/unary-negation-uint';
import { AbiEncoderV2RemovalUpgrader } from './v0.7-to-v0.8/new-restrictions/abi-encoder-v2-removal';
import { NestedCastOptimizer } from './v0.7-to-v0.8/new-restrictions/nested-cast-optimizer';

// v0.7 → v0.8 custom upgrader
import { StackDepthReducerUpgrader } from './v0.7-to-v0.8/custom/stack-depth-reducer';

// Version configuration
import {
    SolidityMajorVersion,
    VERSION_TRANSITIONS,
    getUpgradersForTransition,
    getUpgradersForSingleStep,
    normalizeVersion
} from './version-config';

export class UpgraderRegistry {
    private static upgraders = new Map<string, () => BaseASTUpgrader<any>>([
        // v0.4 → v0.5
        ['constructor', () => new ConstructorUpgrader()],
        ['constantToView', () => new ConstantToViewUpgrader()],
        ['explicitVisibility', () => new ExplicitVisibilityUpgrader()],
        ['dataLocation', () => new DataLocationUpgrader()],
        ['emitEvent', () => new EmitEventUpgrader()],
        ['throwToAssert', () => new ThrowToAssertUpgrader()],
        ['sha3ToKeccak', () => new Sha3ToKeccakUpgrader()],
        ['blockBlockhash', () => new BlockBlockhashUpgrader()],
        ['suicideToSelfdestruct', () => new SuicideToSelfdestructUpgrader()],
        ['lowLevelCallTuple', () => new LowLevelCallTupleUpgrader()],
        ['addressPayable', () => new AddressPayableUpgrader()],
        ['varToExplicitType', () => new VarToExplicitTypeUpgrader()],
        ['msgValuePayable', () => new MsgValuePayableUpgrader()],
        ['contractTypeConversion', () => new ContractTypeConversionUpgrader()],
        ['payableFallbackCast', () => new PayableFallbackCastUpgrader()],
        ['contractAddressMember', () => new ContractAddressMemberUpgrader()],
        ['contractToAddress', () => new ContractToAddressUpgrader()],
        ['bytesUintConversion', () => new BytesUintConversionUpgrader()],
        ['callcodeToDelegatecall', () => new CallcodeToDelegatecallUpgrader()],
        ['literalToBytes', () => new LiteralToBytesUpgrader()],
        ['hexPrefix', () => new HexPrefixUpgrader()],
        ['baseConstructor', () => new BaseConstructorUpgrader()],
        ['hexLiteralUnit', () => new HexLiteralUnitUpgrader()],
        ['trailingDot', () => new TrailingDotUpgrader()],
        ['yearsUnit', () => new YearsUnitUpgrader()],
        ['emptyStruct', () => new EmptyStructUpgrader()],
        ['tupleAssignment', () => new TupleAssignmentUpgrader()],
        ['nonCompileTimeConstant', () => new NonCompileTimeConstantUpgrader()],
        ['uninitializedStorage', () => new UninitializedStorageUpgrader()],
        ['emptyComponent', () => new EmptyComponentUpgrader()],
        ['recursiveStruct', () => new RecursiveStructUpgrader()],
        ['zeroLengthArray', () => new ZeroLengthArrayUpgrader()],
        ['arithmeticToBool', () => new ArithmeticToBoolUpgrader()],
        ['unaryPlus', () => new UnaryPlusUpgrader()],
        ['abiEncodeLiteral', () => new AbiEncodeLiteralUpgrader()],
        ['emptyReturn', () => new EmptyReturnUpgrader()],
        ['modifierOnAbstract', () => new ModifierOnAbstractUpgrader()],
        ['namedFunctionType', () => new NamedFunctionTypeUpgrader()],
        ['singleStatementVarDecl', () => new SingleStatementVarDeclUpgrader()],
        ['reservedKeyword', () => new ReservedKeywordUpgrader()],
        ['signedShiftToDivision', () => new SignedShiftToDivisionUpgrader()],
        ['doWhileContinue', () => new DoWhileContinueUpgrader()],
        ['callPadding', () => new CallPaddingUpgrader()],
        ['callToStaticcall', () => new CallToStaticcallUpgrader()],
        // ['abiEncoderPadding', () => new AbiEncoderPaddingUpgrader()],  // merged into single-bytes-argument.ts
        ['callGasToOptions', () => new CallGasToOptionsUpgrader()],
        ['singleBytesArgument', () => new SingleBytesArgumentUpgrader()],
        ['c99ScopeRules', () => new C99ScopeRulesUpgrader()],
        ['identifierAlreadyDeclared', () => new IdentifierAlreadyDeclaredUpgrader()],
        ['addressChecksum', () => new AddressChecksumUpgrader()],
        ['addressLiteralZero', () => new AddressLiteralZeroUpgrader()],
        ['removePragmaExperimental', () => new RemovePragmaExperimentalUpgrader()],
        
        // v0.5 → v0.6
        ['fallback', () => new FallbackUpgrader()],
        ['virtualOverride', () => new VirtualOverrideUpgrader()],
        ['arrayLengthAssignment', () => new ArrayLengthAssignmentUpgrader()],
        ['abstractContract', () => new AbstractContractUpgrader()],
        ['libraryFunctions', () => new LibraryFunctionsUpgrader()],
        ['assemblyVariableNames', () => new AssemblyVariableNamesUpgrader()],
        ['assemblyShadowing', () => new AssemblyShadowingUpgrader()],
        ['assemblyBuiltinFunctions', () => new AssemblyBuiltinFunctionsUpgrader()],
        ['stateVariableShadowing', () => new StateVariableShadowingUpgrader()],
        ['externalFunctionAddress', () => new ExternalFunctionAddressUpgrader()],
        ['arrayPushReturn', () => new ArrayPushReturnUpgrader()],
        ['expBaseTypeUpgrade', () => new ExponentiationBaseTypeUpgrader()],
        ['natspecReturnParam', () => new NatSpecReturnParamUpgrader()],
        
        // v0.6 → v0.7
        ['exponentiationShiftType', () => new ExponentiationShiftTypeUpgrader()],
        ['gasValueSyntax', () => new GasValueSyntaxUpgrader()],
        ['nowDeprecation', () => new NowDeprecationUpgrader()],
        ['natspecComment', () => new NatSpecCommentUpgrader()],
        ['gweiKeyword', () => new GweiKeywordUpgrader()],
        ['unicodeStringLiteral', () => new UnicodeStringLiteralUpgrader()],
        ['stateMutabilityInheritance', () => new StateMutabilityInheritanceUpgrader()],
        ['assemblyDotToUnderscore', () => new AssemblyDotToUnderscoreUpgrader()],
        ['storageSlotOffset', () => new StorageSlotOffsetUpgrader()],
        ['assemblyFunctionScope', () => new AssemblyFunctionScopeUpgrader()],
        ['constructorVisibility', () => new ConstructorVisibilityUpgrader()],
        ['libraryVirtual', () => new LibraryVirtualUpgrader()],
        ['duplicateEvents', () => new DuplicateEventsUpgrader()],
        ['usingForInheritance', () => new UsingForInheritanceUpgrader()],
        ['signedShift', () => new SignedShiftUpgrader()],
        ['finneyAndSzabo', () => new FinneyAndSzaboUpgrader()],
        ['mappingStructAssignment', () => new MappingStructAssignmentUpgrader()],
        
        // v0.7 → v0.8
        // Experimental feature (disabled by default, can be enabled manually with --upgraders=immutable)
        ['immutable', () => new ImmutableUpgrader()],
        // Upgraders enabled by default
        ['safeMathRemoval', () => new SafeMathRemovalUpgrader()],
        ['exponentiationAssociativity', () => new ExponentiationAssociativityUpgrader()],
        ['assertPanic', () => new AssertPanicUpgrader()],
        ['bytesEncodingCheck', () => new BytesEncodingCheckUpgrader()],
        ['constantPrecision', () => new ConstantPrecisionUpgrader()],
        ['byteToBytes1', () => new ByteToBytes1Upgrader()],
        ['addressLiteralConversion', () => new AddressLiteralConversionUpgrader()],
        ['intLiteralConversion', () => new IntLiteralConversionUpgrader()],
        ['enumLiteralConversion', () => new EnumLiteralConversionUpgrader()],
        ['addressPayableConversion', () => new AddressPayableConversionUpgrader()],
        ['explicitTypeConversion', () => new ExplicitTypeConversionUpgrader()],
        ['payableConversion', () => new PayableConversionUpgrader()],
        ['intBytesConversion', () => new IntBytesConversionUpgrader()],
        ['contractUintConversion', () => new ContractUintConversionUpgrader()],
        ['addressBytesConversion', () => new AddressBytesConversionUpgrader()],
        ['functionCallOptions', () => new FunctionCallOptionsUpgrader()],
        ['globalLogFunctions', () => new GlobalLogFunctionsUpgrader()],
        ['largeEnum', () => new LargeEnumUpgrader()],
        ['reservedIdentifiers', () => new ReservedIdentifiersUpgrader()],
        ['txOriginMsgSender', () => new TxOriginMsgSenderUpgrader()],
        ['addressLiteralToPayable', () => new AddressLiteralToPayableUpgrader()],
        ['stringEscape', () => new StringEscapeUpgrader()],
        ['uintToAddressPayable', () => new UintToAddressPayableUpgrader()],
        ['contractToAddressPayable', () => new ContractToAddressPayableUpgrader()],
        ['chainidView', () => new ChainidViewUpgrader()],
        ['unaryNegationUint', () => new UnaryNegationUintUpgrader()],
        ['abiEncoderV2Removal', () => new AbiEncoderV2RemovalUpgrader()],
        // v0.7 → v0.8 custom
        ['stackDepthReducer', () => new StackDepthReducerUpgrader()],
        // v0.7 → v0.8 optimization (run at the end of the pipeline)
        ['nestedCastOptimizer', () => new NestedCastOptimizer()],
    ]);

    /** Register a new upgrader. */
    static register(name: string, factory: () => BaseASTUpgrader<any>): void {
        this.upgraders.set(name, factory);
    }

    /** Get an upgrader by name. */
    static get(name: string): BaseASTUpgrader<any> | undefined {
        const factory = this.upgraders.get(name);
        return factory ? factory() : undefined;
    }

    /** Get the names of all registered upgraders. */
    static list(): string[] {
        return Array.from(this.upgraders.keys());
    }

    /** 
     * Get multiple upgraders by name.
     * Supports both class-name format (for example, ConstructorUpgrader)
     * and registry-name format (for example, constructor).
     */
    static getMultiple(names: string[]): PostprocessorList {
        return names
            .map(name => {
                // Try direct lookup first.
                let upgrader = this.get(name);
                if (upgrader) return upgrader;
                
                // Convert from class-name format to registry-name format.
                // "ConstructorUpgrader" → "constructor"
                // "EmitEventUpgrader" → "emitEvent"
                const normalizedName = name
                    .replace(/Upgrader$/, '')  // Remove the trailing "Upgrader".
                    .replace(/^./, c => c.toLowerCase()); // Lowercase the first character.
                
                upgrader = this.get(normalizedName);
                return upgrader;
            })
            .filter((u): u is BaseASTUpgrader<any> => u !== undefined);
    }

    /** Get all built-in upgraders. */
    static getAll(): PostprocessorList {
        return this.getMultiple(this.list());
    }

    /** Get the default upgrader set (constructor only). */
    static getDefaults(): PostprocessorList {
        return this.getMultiple(['constructor']);
    }

    // =========================================================================
    // Version-based upgrader retrieval methods
    // =========================================================================

    /**
     * Get the upgraders required for the specified version transition.
     * @param from Start version (for example, '0.4', '0.4.26')
     * @param to End version (for example, '0.8', '0.8.0')
     * @returns Array of upgraders in application order
     */
    static getForVersionTransition(from: string, to: string): PostprocessorList {
        const upgraderNames = getUpgradersForTransition(from, to);
        return this.getMultiple(upgraderNames);
    }

    /**
     * Get the upgraders required for a single-step version transition.
     * @param from Start version (for example, '0.4')
     * @param to End version (for example, '0.5')
     * @returns Array of upgraders
     */
    static getForSingleStep(from: string, to: string): PostprocessorList {
        const upgraderNames = getUpgradersForSingleStep(from, to);
        return this.getMultiple(upgraderNames);
    }

    /**
     * Get the list of available version transitions.
     */
    static getVersionTransitions() {
        return VERSION_TRANSITIONS;
    }

    /**
     * Normalize a version string.
     */
    static normalizeVersion(version: string): SolidityMajorVersion {
        return normalizeVersion(version);
    }
}
