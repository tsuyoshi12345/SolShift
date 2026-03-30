/**
 * stack-depth-reducer.ts
 * 
 * Project-specific Solidity 0.8 handling: automatically resolve
 * "Stack too deep" errors.
 * 
 * Problem:
 * - ABI coder v2 is enabled by default in Solidity 0.8.
 * - When public/external functions have many parameters (roughly 9 or more),
 *   the internal Yul generated for ABI encoding/decoding can exceed the EVM
 *   stack limit of 16 slots.
 * - Example error: "Stack too deep when compiling inline assembly: Variable headStart is 1 slot(s) too deep"
 * 
 * Solution algorithm (internal function extraction):
 * 1. Detection conditions:
 *    - visibility is public or external
 *    - parameter count + return count >= PARAM_THRESHOLD (default: 9)
 *    - or an emit statement inside the function body has >= EVENT_EMIT_THRESHOLD arguments (default: 9)
 * 
 * 2. Transformation method:
 *    a. Move the original function body into a new internal function `_${name}Impl`
 *    b. Change the original function so it only delegates to the new internal function
 *    c. ABI compatibility is fully preserved (the external interface remains unchanged)
 * 
 * 3. Why this works:
 *    - public/external functions get ABI coder v2 encoding/decoding logic generated automatically
 *    - internal functions do not get that extra generated logic
 *    - separating the body into an internal function separates the stack slots used by the ABI coder
 *      from the stack slots used by the function logic
 * 
 * Examples:
 * - Input (public function with 11 parameters):
 *   function trade(address tokenGet, uint amountGet, ..., uint amount) public {
 *       bytes32 hash = keccak256(abi.encodePacked(address(this), tokenGet, ...));
 *       require(orders[user][hash] || ecrecover(...) == user);
 *       // ... body logic ...
 *   }
 * 
 * - Output:
 *   function trade(address tokenGet, uint amountGet, ..., uint amount) public {
 *       _tradeImpl(tokenGet, amountGet, ..., amount);
 *   }
 *   function _tradeImpl(address tokenGet, uint amountGet, ..., uint amount) internal {
 *       bytes32 hash = keccak256(abi.encodePacked(address(this), tokenGet, ...));
 *       require(orders[user][hash] || ecrecover(...) == user);
 *       // ... body logic ...
 *   }
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    FunctionDefinition,
    FunctionKind,
    FunctionVisibility,
    FunctionStateMutability,
    ContractDefinition,
    Identifier,
    Block,
    ParameterList,
    VariableDeclaration,
    DataLocation,
    StateVariableVisibility,
    Mutability,
    ElementaryTypeName,
    ExpressionStatement,
    Return,
    Expression,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/** Threshold for parameter count + return count (functions at or above this are transformed). */
const PARAM_THRESHOLD = 9;

/** Threshold for emit argument count (functions at or above this are transformed). */
const EVENT_EMIT_THRESHOLD = 9;

/**
 * Information about a transformation target.
 */
interface StackDepthTarget {
    funcDef: FunctionDefinition;
    contract: ContractDefinition;
    reason: string;
    paramCount: number;
    returnCount: number;
}

/**
 * Upgrader that avoids Stack too deep errors by extracting the bodies of
 * public/external functions into internal functions.
 */
export class StackDepthReducerUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'stackDepthReducer';
    readonly description = 'Extract public/external function bodies into internal functions to avoid Stack too deep errors';

    private context!: ASTContext;
    private nextIdCounter!: number;

    /**
        * Only SourceUnit nodes are supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node.constructor.name === 'SourceUnit';
    }

    /**
        * Get the next node ID.
     */
    private nextId(): number {
        return this.nextIdCounter++;
    }

    /**
        * Collect the names of existing functions in the contract.
     */
    private collectExistingFunctionNames(contract: ContractDefinition): Set<string> {
        const names = new Set<string>();
        try {
            const funcs = contract.getChildrenByType(FunctionDefinition);
            for (const func of funcs) {
                if (func.name) {
                    names.add(func.name);
                }
            }
        } catch {
            // getChildrenByType can be incomplete in mock environments.
        }
        return names;
    }

    /**
     * Generate an internal function name with collision checks.
     */
    private generateImplName(funcName: string, existingNames: Set<string>): string {
        const baseName = `_${funcName}Impl`;
        
        if (!existingNames.has(baseName)) {
            return baseName;
        }

        // If there is a collision, add a suffix.
        let suffix = 2;
        while (existingNames.has(`${baseName}_${suffix}`)) {
            suffix++;
        }

        const resolvedName = `${baseName}_${suffix}`;
          console.log(`[StackDepthReducer] Naming collision detected: ${baseName} → ${resolvedName}`);
        return resolvedName;
    }

    /**
      * Get the maximum number of arguments used in emit statements within a function.
     */
    private getMaxEmitArgCount(funcDef: FunctionDefinition): number {
        let maxCount = 0;
        try {
            const funcCalls = funcDef.getChildrenByType(FunctionCall);
            for (const fc of funcCalls) {
                // Detect FunctionCall nodes inside EmitStatement nodes.
                if (fc.kind === FunctionCallKind.FunctionCall) {
                    const parent = fc.parent;
                    if (parent && (parent.constructor.name === 'EmitStatement' || (parent as any).type === 'EmitStatement')) {
                        const argCount = fc.vArguments?.length || 0;
                        if (argCount > maxCount) {
                            maxCount = argCount;
                        }
                    }
                }
            }
        } catch {
            // Mock-environment fallback.
        }
        return maxCount;
    }

    /**
     * Detect transformation targets.
     */
    private detectTargets(sourceUnit: SourceUnit): StackDepthTarget[] {
        const targets: StackDepthTarget[] = [];

        let contracts: ContractDefinition[];
        try {
            contracts = sourceUnit.getChildrenByType(ContractDefinition);
        } catch {
            return targets;
        }

        for (const contract of contracts) {
            let funcDefs: FunctionDefinition[];
            try {
                funcDefs = contract.getChildrenByType(FunctionDefinition);
            } catch {
                continue;
            }

            for (const funcDef of funcDefs) {
                // Only public/external functions are eligible.
                if (funcDef.visibility !== FunctionVisibility.Public &&
                    funcDef.visibility !== FunctionVisibility.External) {
                    continue;
                }

                // Exclude constructors.
                if (funcDef.isConstructor || funcDef.kind === FunctionKind.Constructor) {
                    continue;
                }

                // Exclude receive/fallback functions.
                if (funcDef.kind === FunctionKind.Receive || funcDef.kind === FunctionKind.Fallback) {
                    continue;
                }

                // Exclude functions without a body, such as interface declarations.
                if (!funcDef.vBody) {
                    continue;
                }

                const paramCount = funcDef.vParameters?.vParameters?.length || 0;
                const returnCount = funcDef.vReturnParameters?.vParameters?.length || 0;
                const totalSlots = paramCount + returnCount;

                // Also check the number of emit arguments.
                const maxEmitArgs = this.getMaxEmitArgCount(funcDef);

                let reason = '';

                if (totalSlots >= PARAM_THRESHOLD) {
                    reason = `parameter count ${paramCount} + return count ${returnCount} = ${totalSlots} >= ${PARAM_THRESHOLD}`;
                } else if (maxEmitArgs >= EVENT_EMIT_THRESHOLD) {
                    reason = `emit argument count ${maxEmitArgs} >= ${EVENT_EMIT_THRESHOLD}`;
                } else {
                    continue;
                }

                targets.push({
                    funcDef,
                    contract,
                    reason,
                    paramCount,
                    returnCount
                });
            }
        }

        return targets;
    }

    /**
        * Clone a parameter list.
     */
    private cloneParameterList(
        original: ParameterList, 
        scope: number
    ): ParameterList {
        const clonedVars: VariableDeclaration[] = [];

        for (const param of original.vParameters) {
            // Clone typeName.
            let clonedTypeName: any = undefined;
            if ((param as any).vType) {
                clonedTypeName = this.cloneTypeName((param as any).vType);
            }

            const clonedVar = new VariableDeclaration(
                this.nextId(), '0:0:0',
                param.constant,
                param.indexed,
                param.name,
                scope,
                param.stateVariable,
                param.storageLocation,
                (param as any).visibility || StateVariableVisibility.Default,
                param.mutability,
                param.typeString,
                (param as any).typeIdentifier || undefined,
                undefined,  // documentation
                clonedTypeName
            );
            this.context.register(clonedVar);
            clonedVars.push(clonedVar);
        }

        const clonedList = new ParameterList(
            this.nextId(), '0:0:0', clonedVars
        );
        this.context.register(clonedList);

        return clonedList;
    }

    /**
     * Clone a type-name node (simplified implementation).
     */
    private cloneTypeName(original: ASTNode): ASTNode {
        // ElementaryTypeName case.
        if (original.constructor.name === 'ElementaryTypeName' || (original as any).type === 'ElementaryTypeName') {
            const elem = original as any;
            const cloned = new ElementaryTypeName(
                this.nextId(), '0:0:0',
                elem.typeString || elem.name,
                elem.typeIdentifier || undefined,
                elem.name || elem.typeString
            );
            this.context.register(cloned);
            return cloned;
        }

        // For other types (UserDefinedTypeName, Mapping, ArrayTypeName, etc.),
        // create a new node with a fresh ID and preserve the type information
        // via typeString using a simplified ElementaryTypeName fallback.
        const fallback = new ElementaryTypeName(
            this.nextId(), '0:0:0',
            (original as any).typeString || 'uint256',
            (original as any).typeIdentifier || undefined,
            (original as any).typeString || 'uint256'
        );
        this.context.register(fallback);
        return fallback;
    }

    /**
        * Create a delegation-call body.
     * 
        * No return value: _tradeImpl(arg1, arg2, ...);
        * With return values: return _tradeImpl(arg1, arg2, ...);
     */
    private createDelegateBody(
        originalFunc: FunctionDefinition,
        implName: string,
        implFuncId: number,
        contractId: number
    ): Block {
        // Argument list: reference the original parameter names as identifiers.
        const callArgs: Identifier[] = [];
        for (const param of originalFunc.vParameters.vParameters) {
            const argId = new Identifier(
                this.nextId(), '0:0:0',
                param.typeString,
                undefined,
                param.name,
                param.id
            );
            this.context.register(argId);
            callArgs.push(argId);
        }

        // Identifier referencing _implName.
        const implRef = new Identifier(
            this.nextId(), '0:0:0',
            `function (${originalFunc.vParameters.vParameters.map(p => p.typeString).join(',')})`,
            undefined,
            implName,
            implFuncId
        );
        this.context.register(implRef);

        // Create the FunctionCall node.
        const funcCall = new FunctionCall(
            this.nextId(), '0:0:0',
            originalFunc.vReturnParameters.vParameters.length > 0
                ? originalFunc.vReturnParameters.vParameters.map(p => p.typeString).join(',')
                : 'tuple()',
            undefined,
            FunctionCallKind.FunctionCall,
            implRef,
            callArgs
        );
        this.context.register(funcCall);

        // Use either ExpressionStatement or Return depending on whether the function returns a value.
        let statement: ASTNode;
        const hasReturn = originalFunc.vReturnParameters.vParameters.length > 0;

        if (hasReturn) {
            // return _impl(args...);
            statement = new Return(
                this.nextId(), '0:0:0',
                originalFunc.vReturnParameters.id,
                funcCall
            );
        } else {
            // _impl(args...);
            statement = new ExpressionStatement(
                this.nextId(), '0:0:0',
                funcCall
            );
        }
        this.context.register(statement);

        // Wrap the statement in a block.
        const body = new Block(
            this.nextId(), '0:0:0',
            [statement as any]
        );
        this.context.register(body);

        return body;
    }

    /**
        * Transform the target function by extracting its body into an internal function.
     */
    private transformFunction(
        target: StackDepthTarget,
        existingNames: Set<string>
    ): void {
        const { funcDef, contract } = target;

        // Generate the internal function name.
        const implName = this.generateImplName(funcDef.name, existingNames);
        existingNames.add(implName);

        // --- Create the internal function ---

        // Clone the parameter lists.
        const implParams = this.cloneParameterList(funcDef.vParameters, contract.id);
        const implReturns = this.cloneParameterList(funcDef.vReturnParameters, contract.id);

        // Move the original body into the internal function.
        const originalBody = funcDef.vBody!;

        // Create the internal FunctionDefinition.
        const implFunc = new FunctionDefinition(
            this.nextId(), '0:0:0',
            contract.id,
            FunctionKind.Function,
            implName,
            false,                               // virtual
            FunctionVisibility.Internal,         // changed to internal
            funcDef.stateMutability,             // preserve stateMutability
            false,                               // isConstructor
            implParams,
            implReturns,
            [],                                  // modifiers — unnecessary for internal functions
            undefined,                           // overrideSpecifier
            originalBody                         // reuse the original body as-is
        );
        this.context.register(implFunc);

        // Append the internal function to the contract.
        try {
            contract.appendChild(implFunc);
        } catch {
            // Fallback for mock environments.
            (contract as any).__stackDepthImplFunctions = (contract as any).__stackDepthImplFunctions || [];
            (contract as any).__stackDepthImplFunctions.push({
                name: implName,
                funcId: implFunc.id
            });
        }

        // --- Replace the original function body with a delegation call ---
        const delegateBody = this.createDelegateBody(funcDef, implName, implFunc.id, contract.id);

        // Replace the body.
        try {
            // Detach the original body and assign the new one.
            (funcDef as any).vBody = delegateBody;
            delegateBody.parent = funcDef;
        } catch {
            console.warn(`[StackDepthReducer] ${funcDef.name}: failed to replace function body`);
        }

        console.log(`[StackDepthReducer] Extracted ${contract.name}.${funcDef.name}() into ${implName}() (${target.reason})`);
    }

    /**
     * Main processing entry point.
     */
    process(node: SourceUnit, context: ASTContext): void {
        this.context = context;
        this.nextIdCounter = context.lastId + 1;

        // Detect transformation targets.
        const targets = this.detectTargets(node);

        if (targets.length === 0) {
            console.log('[StackDepthReducer] No functions exceeding stack depth threshold');
            return;
        }

        console.log(`[StackDepthReducer] Found ${targets.length} function(s) potentially exceeding stack depth`);

        // Group by contract and process each group.
        const byContract = new Map<number, StackDepthTarget[]>();
        for (const target of targets) {
            const contractId = target.contract.id;
            const existing = byContract.get(contractId);
            if (existing) {
                existing.push(target);
            } else {
                byContract.set(contractId, [target]);
            }
        }

        let totalTransformed = 0;

        for (const [contractId, contractTargets] of byContract) {
            const contract = contractTargets[0].contract;
            const existingNames = this.collectExistingFunctionNames(contract);

            for (const target of contractTargets) {
                this.transformFunction(target, existingNames);
                totalTransformed++;
            }
        }

        console.log(`[StackDepthReducer] Transformed ${totalTransformed} function(s) into internal delegation pattern`);
    }
}
