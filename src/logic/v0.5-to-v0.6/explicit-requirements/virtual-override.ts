/**
 * Virtual/Override upgrader
 * 
 * Starting with Solidity 0.6.0, overriding a parent-contract function requires:
 * - Parent function: the virtual keyword
 * - Child function: the override keyword
 * 
 * Conversion rules:
 * 1. Add virtual to all non-interface functions that may be overridden
 * 2. Add virtual to all unimplemented functions outside interfaces
 * 3. For single inheritance, add override to each overriding function
 * 4. For multiple inheritance, add override(A, B, ..) and list every contract
 *    that defines the overridden function
 * 5. Add abstract to contracts that contain unimplemented functions
 * 
 * Examples:
 *   // Parent
 *   function foo() public { }           → function foo() public virtual { }
 *   
 *   // Child (single inheritance)
 *   function foo() public { }           → function foo() public override { }
 *   
 *   // Child (multiple inheritance)
 *   function foo() public { }           → function foo() public override(Base1, Base2) { }
 */
import {
    ContractDefinition,
    ContractKind,
    FunctionDefinition,
    FunctionKind,
    FunctionVisibility,
    FunctionStateMutability,
    OverrideSpecifier,
    UserDefinedTypeName,
    ASTNode,
    ASTContext,
    ParameterList,
    VariableDeclaration,
    Block,
    ExpressionStatement,
    FunctionCall,
    FunctionCallKind,
    MemberAccess,
    Identifier,
    ElementaryTypeName,
    ArrayTypeName,
    Mapping,
    TypeName,
    Return,
    SourceUnit,
    ASTNodeFactory
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Information about functions that conflict under multiple inheritance.
 */
interface ConflictingFunctionInfo {
    /** Function signature. */
    signature: string;
    /** Contracts that define the function. */
    definingContracts: ContractDefinition[];
    /** Original function definition used for parameter information. */
    originalFunction: FunctionDefinition;
}

/**
 * Collected override information.
 */
interface OverrideInfo {
    /** Functions that are overridden and therefore need virtual on the parent side. */
    overriddenFunctions: Set<FunctionDefinition>;
    /** Overriding functions and the parent contracts they override. */
    overridingFunctions: Map<FunctionDefinition, ContractDefinition[]>;
    /** Contracts with unimplemented functions, which therefore need abstract. */
    abstractContracts: Set<ContractDefinition>;
    /** Conflicting functions under multiple inheritance that need generated overrides. */
    conflictingFunctions: Map<ContractDefinition, ConflictingFunctionInfo[]>;
}

/**
 * Get a function signature: name + parameter types.
 */
function getFunctionSignature(func: FunctionDefinition): string {
    const paramTypes = func.vParameters.vParameters
        .map(p => p.typeString || '')
        .join(',');
    return `${func.name}(${paramTypes})`;
}

/**
 * Check whether a contract is an interface.
 */
function isInterface(contract: ContractDefinition): boolean {
    return contract.kind === ContractKind.Interface;
}

/**
 * Check whether a function has an implementation.
 */
function hasImplementation(func: FunctionDefinition): boolean {
    return func.vBody !== undefined;
}

/**
 * Get the direct base contracts of a contract.
 */
function getDirectBaseContracts(contract: ContractDefinition, context: ASTContext): ContractDefinition[] {
    const bases: ContractDefinition[] = [];
    
    for (const baseSpec of contract.vInheritanceSpecifiers) {
        const baseRef = baseSpec.vBaseType;
        if (baseRef && baseRef.referencedDeclaration !== undefined) {
            const baseContract = context.locate(baseRef.referencedDeclaration);
            if (baseContract instanceof ContractDefinition) {
                bases.push(baseContract);
            }
        }
    }
    
    return bases;
}

/**
 * Get all ancestor contracts recursively.
 */
function getAllAncestors(contract: ContractDefinition, context: ASTContext): ContractDefinition[] {
    const ancestors: ContractDefinition[] = [];
    const visited = new Set<number>();
    
    function collect(c: ContractDefinition) {
        for (const base of getDirectBaseContracts(c, context)) {
            if (!visited.has(base.id)) {
                visited.add(base.id);
                ancestors.push(base);
                collect(base);
            }
        }
    }
    
    collect(contract);
    return ancestors;
}

/**
 * Filter parent/child contract pairs so only the most-derived contracts remain.
 * 
 * Example: if ERC20Base inherits ERC20I, then [ERC20Base, ERC20I] becomes
 * [ERC20Base], because listing both in an override clause is invalid.
 */
function filterParentChildContracts(
    contracts: ContractDefinition[],
    context: ASTContext
): ContractDefinition[] {
    if (contracts.length <= 1) {
        return contracts;
    }
    
    const result: ContractDefinition[] = [];
    
    for (const contract of contracts) {
        // Check whether this contract is an ancestor of another contract in the set.
        let isParentOfAnother = false;
        
        for (const other of contracts) {
            if (contract.id === other.id) continue;
            
            // If contract appears in other's ancestors, then contract is the parent.
            const otherAncestors = getAllAncestors(other, context);
            if (otherAncestors.some(a => a.id === contract.id)) {
                isParentOfAnother = true;
                break;
            }
        }
        
        // Keep only contracts that are not parents of another candidate.
        if (!isParentOfAnother) {
            result.push(contract);
        }
    }
    
    return result;
}

/**
 * Get the contracts that actually define a function, with multiple inheritance in mind.
 * In Solidity 0.6+, override(Contract1, Contract2) must name the contracts that
 * actually define the overridden function.
 * 
 * Example: if SDAD inherits SDADI and DAO, and SDADI declares AddToken while
 * Dividends implements it inside DAO's ancestry, the result is override(SDADI, Dividends).
 */
function getContractsDefiningFunction(
    contract: ContractDefinition,
    sig: string,
    context: ASTContext
): ContractDefinition[] {
    const result: ContractDefinition[] = [];
    const directBases = getDirectBaseContracts(contract, context);
    
    for (const base of directBases) {
        // Check whether this direct base contract defines the function directly.
        const hasFunc = base.vFunctions.some(f => 
            f.kind !== 'constructor' && f.kind !== 'fallback' && f.kind !== 'receive' &&
            getFunctionSignature(f) === sig
        );
        
        if (hasFunc) {
            // If the base defines it directly, include that base contract.
            result.push(base);
        } else {
            // Otherwise search recursively for ancestors that define the function.
            const ancestors = getAllAncestors(base, context);
            for (const ancestor of ancestors) {
                const ancestorHasFunc = ancestor.vFunctions.some(f =>
                    f.kind !== 'constructor' && f.kind !== 'fallback' && f.kind !== 'receive' &&
                    getFunctionSignature(f) === sig
                );
                if (ancestorHasFunc) {
                    // Add the actual defining ancestor if it is not already present.
                    if (!result.some(r => r.id === ancestor.id)) {
                        result.push(ancestor);
                    }
                }
            }
        }
    }
    
    return result;
}

/**
 * Get contracts that can appear inside override(...), normalized so parent/child
 * pairs collapse to the most-derived contract only.
 */
function getOverrideContractsDefiningFunction(
    contract: ContractDefinition,
    sig: string,
    context: ASTContext
): ContractDefinition[] {
    return filterParentChildContracts(
        getContractsDefiningFunction(contract, sig, context),
        context
    );
}

/**
 * Collect inherited function signatures from all ancestors and track where they are defined.
 */
function getInheritedFunctionSignatures(
    contract: ContractDefinition,
    context: ASTContext
): Map<string, ContractDefinition[]> {
    const sigToContracts = new Map<string, ContractDefinition[]>();
    const ancestors = getAllAncestors(contract, context);
    
    for (const ancestor of ancestors) {
        for (const func of ancestor.vFunctions) {
            // Skip constructors and special functions.
            if (func.kind === 'constructor' || func.kind === 'fallback' || func.kind === 'receive') {
                continue;
            }
            
            const sig = getFunctionSignature(func);
            const existing = sigToContracts.get(sig) || [];
            
            // Add the contract if it has not already been recorded for this signature.
            if (!existing.some(c => c.id === ancestor.id)) {
                existing.push(ancestor);
                sigToContracts.set(sig, existing);
            }
        }
    }
    
    return sigToContracts;
}

/**
 * Collect override information.
 */
function collectOverrideInfo(contracts: ContractDefinition[], context: ASTContext): OverrideInfo {
    const overriddenFunctions = new Set<FunctionDefinition>();
    const overridingFunctions = new Map<FunctionDefinition, ContractDefinition[]>();
    const abstractContracts = new Set<ContractDefinition>();
    const conflictingFunctions = new Map<ContractDefinition, ConflictingFunctionInfo[]>();
    
    // Process each contract.
    for (const contract of contracts) {
        // Skip interfaces, whose functions are implicitly virtual.
        if (isInterface(contract)) {
            continue;
        }
        
        const ancestors = getAllAncestors(contract, context);
        
        // Collect signatures of functions defined in this contract.
        const ownFunctionSigs = new Set<string>();
        for (const func of contract.vFunctions) {
            if (func.kind !== 'constructor' && func.kind !== 'fallback' && func.kind !== 'receive') {
                ownFunctionSigs.add(getFunctionSignature(func));
            }
        }
        
        // Detect conflicting inherited functions when this contract does not define them.
        const inheritedSigs = getInheritedFunctionSignatures(contract, context);
        for (const [sig, definingContracts] of inheritedSigs) {
            // Multiple contracts define the same function, and this contract does not.
            if (definingContracts.length > 1 && !ownFunctionSigs.has(sig)) {
                const actualDefiningContracts = getOverrideContractsDefiningFunction(contract, sig, context);
                
                if (actualDefiningContracts.length > 1) {
                    // Resolve an original function definition for parameter information.
                    let originalFunc: FunctionDefinition | undefined;
                    for (const defContract of actualDefiningContracts) {
                        for (const func of defContract.vFunctions) {
                            if (getFunctionSignature(func) === sig) {
                                // Prefer implementations over interface declarations.
                                if (!originalFunc || hasImplementation(func)) {
                                    originalFunc = func;
                                }
                            }
                        }
                    }
                    
                    if (originalFunc) {
                        const conflicts = conflictingFunctions.get(contract) || [];
                        conflicts.push({
                            signature: sig,
                            definingContracts: actualDefiningContracts,
                            originalFunction: originalFunc
                        });
                        conflictingFunctions.set(contract, conflicts);
                    }
                    
                    // The defining functions need virtual added.
                    for (const defContract of actualDefiningContracts) {
                        if (!isInterface(defContract)) {
                            for (const func of defContract.vFunctions) {
                                if (getFunctionSignature(func) === sig) {
                                    overriddenFunctions.add(func);
                                }
                            }
                        }
                    }
                }
            }
        }
        
        // Process the functions declared in this contract.
        for (const func of contract.vFunctions) {
            // Skip constructors, fallback, and receive.
            if (func.kind === 'constructor' || func.kind === 'fallback' || func.kind === 'receive') {
                continue;
            }
            
            const sig = getFunctionSignature(func);
            const isAbstractFunc = !hasImplementation(func);
            
            // Unimplemented functions need virtual, and the contract becomes abstract.
            if (isAbstractFunc) {
                overriddenFunctions.add(func); // mark it so virtual will be added
                abstractContracts.add(contract);
            }
            
            // Even abstract functions need override if they override a parent function.
            // Detect override relationships by comparing against ancestor functions.
            for (const ancestor of ancestors) {
                for (const ancestorFunc of ancestor.vFunctions) {
                    // Skip constructors and special functions.
                    if (ancestorFunc.kind === 'constructor' || ancestorFunc.kind === 'fallback' || ancestorFunc.kind === 'receive') {
                        continue;
                    }
                    
                    const ancestorSig = getFunctionSignature(ancestorFunc);
                    
                    // Matching signatures mean this is an override.
                    if (sig === ancestorSig) {
                        // Parent functions need virtual unless they are in an interface.
                        if (!isInterface(ancestor)) {
                            overriddenFunctions.add(ancestorFunc);
                        }
                        
                        // Abstract functions also need override when they override a parent.
                        const contractsDefiningFunc = getOverrideContractsDefiningFunction(contract, sig, context);
                        if (contractsDefiningFunc.length > 0) {
                            overridingFunctions.set(func, contractsDefiningFunc);
                        }
                    }
                }
            }
            
            // For implemented functions, collect additional override information.
            if (!isAbstractFunc) {
                // Get the contracts that define this function under multiple inheritance.
                const contractsDefiningFunc = getOverrideContractsDefiningFunction(contract, sig, context);
                
                if (contractsDefiningFunc.length > 0) {
                    overridingFunctions.set(func, contractsDefiningFunc);
                }
            }
        }
    }
    
    return { overriddenFunctions, overridingFunctions, abstractContracts, conflictingFunctions };
}

/**
 * Create a UserDefinedTypeName node.
 */
function createUserDefinedTypeName(
    contract: ContractDefinition,
    context: ASTContext,
    idOffset: number
): UserDefinedTypeName {
    const newId = context.lastId + idOffset;
    
    const typeName = new UserDefinedTypeName(
        newId,
        '0:0:0',
        `type(contract ${contract.name})`,
        `t_contract$_${contract.name}_$${contract.id}`,
        contract.name,
        contract.id,
        undefined
    );
    
    return typeName;
}

export class VirtualOverrideUpgrader extends BaseASTUpgrader<ASTNode> {
    readonly name = 'VirtualOverrideUpgrader';
    readonly description = 'Add virtual on parents, override on children, and abstract where needed for inheritance';

    // Cached override information.
    private overrideInfo: OverrideInfo | null = null;
    private lastContextId: number = -1;

    constructor() {
        super();
    }

    isSupportedNode(node: ASTNode): node is ASTNode {
        return node instanceof FunctionDefinition || node instanceof ContractDefinition || node instanceof SourceUnit;
    }

    process(node: ASTNode, context: ASTContext): void {
        // When given a SourceUnit, process all contracts and functions.
        if (node instanceof SourceUnit) {
            // Collect override information.
            const contracts = [...node.vContracts];
            this.overrideInfo = collectOverrideInfo(contracts, context);
            
            // Process each contract.
            for (const contract of contracts) {
                this.processContract(contract, context);
            }
            
            // Process each function.
            for (const contract of contracts) {
                for (const func of contract.vFunctions) {
                    this.processFunction(func, context);
                }
            }
            return;
        }
        
        // Backward compatibility: process individual nodes after collecting override info once.
        if (this.overrideInfo === null || this.lastContextId !== context.id) {
            const contracts = Array.from(context.nodes).filter(
                (n): n is ContractDefinition => n instanceof ContractDefinition
            );
            this.overrideInfo = collectOverrideInfo(contracts, context);
            this.lastContextId = context.id;
        }

        // Process ContractDefinition nodes for abstract.
        if (node instanceof ContractDefinition) {
            this.processContract(node, context);
            return;
        }

        // Process FunctionDefinition nodes.
        if (node instanceof FunctionDefinition) {
            this.processFunction(node, context);
        }
    }

    private processContract(contract: ContractDefinition, context: ASTContext): void {
        if (!this.overrideInfo) return;
        
        // Add abstract to abstract contracts.
        if (this.overrideInfo.abstractContracts.has(contract)) {
            if (!contract.abstract) {
                (contract as any).abstract = true;
                console.log(`[APPLIED] VirtualOverrideUpgrader: added abstract to ${contract.name}`);
            }
        }
        
        // Handle multiple-inheritance conflicts by generating override functions.
        const conflicts = this.overrideInfo.conflictingFunctions.get(contract);
        if (conflicts && conflicts.length > 0) {
            for (const conflict of conflicts) {
                try {
                    this.generateOverrideFunction(contract, conflict, context);
                } catch (e) {
                    // Emit a warning if generation fails.
                    const contractNames = conflict.definingContracts.map(c => c.name).join(', ');
                    console.warn(`[VirtualOverrideUpgrader] Failed to generate an override function in ${contract.name}: ${conflict.signature}`);
                    console.warn(`  -> Add a function with override(${contractNames}) manually`);
                    console.warn(`  Error: ${e}`);
                }
            }
        }
    }
    
    /**
     * Automatically generate an override function for conflicts in multiple inheritance.
     * 
     * Generated function:
     * function functionName(params) public override(Contract1, Contract2) returns (returnType) {
     *     return super.functionName(args);
     * }
     */
    private generateOverrideFunction(
        contract: ContractDefinition,
        conflict: ConflictingFunctionInfo,
        context: ASTContext
    ): void {
        const originalFunc = conflict.originalFunction;
        const funcName = originalFunc.name;
        
        // Use ASTNodeFactory to manage node IDs automatically.
        const factory = new ASTNodeFactory(context);
        
        // 1. Create the parameter list by copying it from the original function.
        const newParams: VariableDeclaration[] = [];
        for (const param of originalFunc.vParameters.vParameters) {
            const newParam = factory.makeVariableDeclaration(
                false,              // constant
                false,              // indexed
                param.name || `_arg${newParams.length}`,
                contract.id,        // scope
                false,              // stateVariable
                param.storageLocation,
                param.visibility,
                param.mutability,
                param.typeString,
                undefined,          // typeIdentifier
                undefined,          // documentation
                undefined,          // typeName (will be set)
                undefined,          // overrideSpecifier
                undefined           // value
            );
            
            // Clone typeName.
            if (param.vType) {
                const clonedType = this.cloneTypeNameWithFactory(param.vType, factory);
                (newParam as any).vType = clonedType;
                (clonedType as any).parent = newParam;
            }
            
            newParams.push(newParam);
        }
        
        const parameterList = factory.makeParameterList(
            newParams
        );
        for (const p of newParams) {
            (p as any).parent = parameterList;
        }
        
        // 2. Create the return-parameter list.
        const newReturnParams: VariableDeclaration[] = [];
        for (const ret of originalFunc.vReturnParameters.vParameters) {
            const newRet = factory.makeVariableDeclaration(
                false,
                false,
                ret.name || '',
                contract.id,
                false,
                ret.storageLocation,
                ret.visibility,
                ret.mutability,
                ret.typeString,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined
            );
            
            if (ret.vType) {
                const clonedType = this.cloneTypeNameWithFactory(ret.vType, factory);
                (newRet as any).vType = clonedType;
                (clonedType as any).parent = newRet;
            }
            
            newReturnParams.push(newRet);
        }
        
        const returnParameterList = factory.makeParameterList(
            newReturnParams
        );
        for (const r of newReturnParams) {
            (r as any).parent = returnParameterList;
        }
        
        // 3. Create the OverrideSpecifier.
        const overrideTypes: UserDefinedTypeName[] = [];
        for (const baseContract of conflict.definingContracts) {
            const typeName = factory.makeUserDefinedTypeName(
                `contract ${baseContract.name}`,
                undefined,
                baseContract.name,
                baseContract.id,
                undefined
            );
            overrideTypes.push(typeName);
        }
        
        const overrideSpec = factory.makeOverrideSpecifier(
            overrideTypes
        );
        for (const t of overrideTypes) {
            (t as any).parent = overrideSpec;
        }
        
        // 4. Build the function body: super.functionName(arg1, arg2, ...)
        // super identifier
        const superIdentifier = factory.makeIdentifier(
            'type(contract super)',
            undefined,
            'super',
            -1
        );
        
        // Build the typeString for super.functionName.
        const paramTypes = originalFunc.vParameters.vParameters.map(p => p.typeString).join(',');
        const returnTypes = originalFunc.vReturnParameters.vParameters.map(r => r.typeString).join(',');
        const funcTypeString = returnTypes 
            ? `function (${paramTypes}) returns (${returnTypes})`
            : `function (${paramTypes})`;
        
        const superMemberAccess = factory.makeMemberAccess(
            funcTypeString,
            undefined,
            superIdentifier,
            funcName,
            originalFunc.id
        );
        (superIdentifier as any).parent = superMemberAccess;
        
        // Argument list using the parameter names.
        const callArgs: Identifier[] = [];
        for (const param of newParams) {
            const argIdentifier = factory.makeIdentifier(
                param.typeString,
                undefined,
                param.name,
                param.id
            );
            callArgs.push(argIdentifier);
        }
        
        // Call super.functionName(args).
        const superCall = factory.makeFunctionCall(
            originalFunc.vReturnParameters.vParameters.length > 0 
                ? originalFunc.vReturnParameters.vParameters[0].typeString 
                : 'tuple()',
            undefined,
            FunctionCallKind.FunctionCall,
            superMemberAccess,
            callArgs
        );
        (superMemberAccess as any).parent = superCall;
        for (const arg of callArgs) {
            (arg as any).parent = superCall;
        }
        
        // ExpressionStatement or Return.
        let bodyStatement: ASTNode;
        if (newReturnParams.length > 0) {
            // return super.functionName(args);
            const returnStmt = factory.makeReturn(
                -1,  // functionReturnParameters
                superCall
            );
            (superCall as any).parent = returnStmt;
            bodyStatement = returnStmt;
        } else {
            bodyStatement = factory.makeExpressionStatement(
                superCall
            );
            (superCall as any).parent = bodyStatement;
        }
        
        // Block (function body).
        const body = factory.makeBlock(
            [bodyStatement]
        );
        (bodyStatement as any).parent = body;
        
        // 5. Create the FunctionDefinition.
        // Determine visibility by inheriting it from the original function,
        // except that external becomes public.
        let visibility = originalFunc.visibility;
        if (visibility === FunctionVisibility.External) {
            visibility = FunctionVisibility.Public;
        }
        
        const newFunction = factory.makeFunctionDefinition(
            contract.id,        // scope
            FunctionKind.Function,
            funcName,
            false,              // virtual
            visibility,
            originalFunc.stateMutability,
            false,              // isConstructor
            parameterList,
            returnParameterList,
            [],                 // modifiers
            overrideSpec,
            body
        );
        
        // Set parent references.
        (parameterList as any).parent = newFunction;
        (returnParameterList as any).parent = newFunction;
        (overrideSpec as any).parent = newFunction;
        (body as any).parent = newFunction;
        
        // Add the function to the contract. appendChild keeps the AST structure valid.
        contract.appendChild(newFunction);
        
        // The factory registers nodes automatically, so no manual registration is needed.
        
        const contractNames = conflict.definingContracts.map(c => c.name).join(', ');
        console.log(`[APPLIED] VirtualOverrideUpgrader: added override function to ${contract.name}: ${funcName}(override(${contractNames}))`);
    }
    
    /**
     * Clone a TypeName node using the factory-based implementation.
     */
    private cloneTypeNameWithFactory(typeName: ASTNode, factory: ASTNodeFactory): ASTNode {
        if (typeName instanceof ElementaryTypeName) {
            // ElementaryTypeName constructor: (id, src, typeString, typeIdentifier, name, stateMutability, raw)
            // Argument order for makeElementaryTypeName: typeString, typeIdentifier, name, stateMutability
            return factory.makeElementaryTypeName(
                typeName.typeString,      // typeString (for example: "address", "uint256")
                typeName.typeIdentifier,  // typeIdentifier (for example: "t_address", "t_uint256")
                typeName.name,            // name (for example: "address", "uint256")
                typeName.stateMutability  // stateMutability (for example: "nonpayable", "payable")
            );
        }
        if (typeName instanceof UserDefinedTypeName) {
            // UserDefinedTypeName constructor: (id, src, typeString, typeIdentifier, name, referencedDeclaration, path, raw)
            // Argument order for makeUserDefinedTypeName: typeString, typeIdentifier, name, referencedDeclaration, path
            return factory.makeUserDefinedTypeName(
                typeName.typeString,           // typeString
                typeName.typeIdentifier,       // typeIdentifier  
                typeName.name || '',           // name
                typeName.referencedDeclaration, // referencedDeclaration
                undefined                       // path (IdentifierPath - 0.8.x and later)
            );
        }
        // ArrayTypeName case (for example: uint256[], address[2], etc.)
        if (typeName instanceof ArrayTypeName) {
            const clonedBaseType = this.cloneTypeNameWithFactory(typeName.vBaseType, factory) as TypeName;
            // ArrayTypeName constructor: (id, src, typeString, typeIdentifier, baseType, length, raw)
            // Argument order for makeArrayTypeName: typeString, typeIdentifier, baseType, length
            const arrayType = factory.makeArrayTypeName(
                typeName.typeString,
                typeName.typeIdentifier,
                clonedBaseType,
                typeName.vLength  // undefined = dynamic array, Literal = fixed-size array
            );
            (clonedBaseType as any).parent = arrayType;
            return arrayType;
        }
        // Mapping case (for example: mapping(address => uint256), etc.)
        if (typeName instanceof Mapping) {
            const clonedKeyType = this.cloneTypeNameWithFactory(typeName.vKeyType, factory) as TypeName;
            const clonedValueType = this.cloneTypeNameWithFactory(typeName.vValueType, factory) as TypeName;
            // Mapping constructor: (id, src, typeString, typeIdentifier, keyType, valueType, raw)
            // Argument order for makeMapping: typeString, typeIdentifier, keyType, valueType
            const mappingType = factory.makeMapping(
                typeName.typeString,
                typeName.typeIdentifier,
                clonedKeyType,
                clonedValueType
            );
            (clonedKeyType as any).parent = mappingType;
            (clonedValueType as any).parent = mappingType;
            return mappingType;
        }
        // Return other unsupported types as-is (such as FunctionTypeName).
        console.warn(`[VirtualOverrideUpgrader] Unsupported TypeName: ${typeName.constructor.name} - using the original node as-is`);
        return typeName;
    }

    private processFunction(func: FunctionDefinition, context: ASTContext): void {
        if (!this.overrideInfo) return;
        
        // Skip constructor, fallback, and receive.
        if (func.kind === 'constructor' || func.kind === 'fallback' || func.kind === 'receive') {
            return;
        }

        // Check whether the parent contract is an interface.
        const parent = func.vScope;
        if (parent instanceof ContractDefinition && isInterface(parent)) {
            // Do not add virtual to interface functions.
            return;
        }

        // Add virtual when this function is overridden by children.
        if (this.overrideInfo.overriddenFunctions.has(func)) {
            if (!func.virtual) {
                (func as any).virtual = true;
                console.log(`[APPLIED] VirtualOverrideUpgrader: added virtual to ${func.name || 'function'}`);
            }
        }

        // Add override when this function overrides a parent implementation.
        const overriddenFrom = this.overrideInfo.overridingFunctions.get(func);
        if (overriddenFrom && overriddenFrom.length > 0) {
            // Skip if override is already set.
            if (func.vOverrideSpecifier) {
                return;
            }

            // Create the OverrideSpecifier.
            let overrideSpec: OverrideSpecifier;
            
            if (overriddenFrom.length === 1) {
                // Single inheritance: plain override.
                overrideSpec = new OverrideSpecifier(
                    context.lastId + 1,
                    '0:0:0',
                    [] // Empty array = plain override
                );
            } else {
                // Multiple inheritance: override(Base1, Base2, ...)
                const overrides: UserDefinedTypeName[] = [];
                let idOffset = 1;
                
                for (const baseContract of overriddenFrom) {
                    const typeName = createUserDefinedTypeName(baseContract, context, idOffset++);
                    overrides.push(typeName);
                }
                
                overrideSpec = new OverrideSpecifier(
                    context.lastId + idOffset,
                    '0:0:0',
                    overrides
                );
                
                // Set parent references.
                for (const override of overrides) {
                    (override as any).parent = overrideSpec;
                }
            }

            (func as any).vOverrideSpecifier = overrideSpec;
            (overrideSpec as any).parent = func;
        }
    }
}
