/**
 * Constant -> View/Pure upgrader
 * Converts the legacy `constant` modifier to `view` or `pure`.
 *
 * In Solidity 0.5 and later, `constant` was removed in favor of `view`/`pure`:
 * - Functions that read state -> `view`
 * - Functions that do not read state -> `pure`
 *
 * Decision rules:
 * - If `stateMutability` is already `constant`, convert it to `view`
 * - If the function does not reference state variables, convert it to `pure`
 *   (this requires deeper analysis, so the default remains `view`)
 *
 * Additional feature (call-graph analysis):
 * - Automatically promote internal functions called from `view`/`pure` functions
 *   when their current `stateMutability` is `nonpayable`.
 *   Example: function min(uint a, uint b) internal returns (uint)
 *            -> function min(uint a, uint b) internal pure returns (uint)
 *            This is required when it is called from the `view` function balanceOfAt().
 *
 * Target contracts:
 *   ProfitSharing(x2), MiniMeTokenFactory(x2), PlaceHolder, DataBrokerDaoToken, CND,
 *   Crowdsale, JCLYLong
 */
import {
    ContractDefinition,
    FunctionDefinition,
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    Identifier,
    MemberAccess,
    VariableDeclaration,
    FunctionVisibility,
    Assignment,
    UnaryOperation,
    ExpressionStatement,
    StateVariableVisibility,
    ModifierDefinition,
    InlineAssembly
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class ConstantToViewUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'ConstantToViewUpgrader';
    readonly description = 'Convert legacy constant modifiers to view/pure with call-graph analysis';

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(node: SourceUnit, context: ASTContext): void {
        // Phase 1: convert constant functions to view/pure.
        this.convertConstantFunctions(node);

        // Phase 2: promote nonpayable internal functions called from view/pure functions.
        this.propagateStateMutability(node, context);

        // Phase 4: synchronize base declaration mutability with demoted implementations.
        this.alignInheritedMutability(node, context);
    }

    /**
     * Phase 1: convert functions that use the `constant` modifier.
     */
    private convertConstantFunctions(sourceUnit: SourceUnit): void {
        for (const contract of sourceUnit.vContracts) {
            for (const func of contract.vFunctions) {
                this.convertIfConstant(func);
            }
        }
        // Process top-level functions as well.
        for (const child of sourceUnit.children) {
            if (child instanceof FunctionDefinition) {
                this.convertIfConstant(child);
            }
        }
    }

    /**
     * Convert a constant function to view/pure.
     */
    private convertIfConstant(func: FunctionDefinition): void {
        if (func.stateMutability === 'constant') {
            const isPure = this.canBePure(func);
            (func as any).stateMutability = isPure ? 'pure' : 'view';
            console.log(`[APPLIED] ConstantToViewUpgrader: converted constant on ${func.name || 'function'} to ${isPure ? 'pure' : 'view'}`);
            return;
        }

        if ((func as any).constant === true && 
            (!func.stateMutability || func.stateMutability === 'nonpayable')) {
            const isPure = this.canBePure(func);
            (func as any).stateMutability = isPure ? 'pure' : 'view';
            (func as any).constant = false;
            console.log(`[APPLIED] ConstantToViewUpgrader: converted constant flag on ${func.name || 'function'} to ${isPure ? 'pure' : 'view'}`);
        }
    }

    /**
     * Phase 2: propagate state mutability through call-graph analysis.
     *
     * When an internal/private function called from a view/pure function is nonpayable,
     * analyze its body to determine whether it can be promoted to view/pure.
     */
    private propagateStateMutability(sourceUnit: SourceUnit, context: ASTContext): void {
        const allFunctions = new Map<number, FunctionDefinition>();
        for (const contract of sourceUnit.vContracts) {
            for (const func of contract.vFunctions) {
                allFunctions.set(func.id, func);
            }
        }

        let changed = true;
        let iterations = 0;
        const MAX_ITERATIONS = 10;

        while (changed && iterations < MAX_ITERATIONS) {
            changed = false;
            iterations++;

            for (const [, func] of allFunctions) {
                if (func.stateMutability !== 'view' && func.stateMutability !== 'pure') {
                    continue;
                }
                if (!func.vBody) continue;

                const calledFuncs = this.findCalledFunctions(func, allFunctions);
                for (const calledFunc of calledFuncs) {
                    if (calledFunc.stateMutability === 'nonpayable' &&
                        (calledFunc.visibility === FunctionVisibility.Internal ||
                         calledFunc.visibility === FunctionVisibility.Private)) {
                        
                        if (!this.hasStateModification(calledFunc)) {
                            const isPure = this.canBePure(calledFunc);
                            const newMutability = isPure ? 'pure' : 'view';
                            (calledFunc as any).stateMutability = newMutability;
                            changed = true;
                            console.log(
                                `[APPLIED] ConstantToViewUpgrader: promoted ${calledFunc.name} to ` +
                                `${newMutability} because it is called from ${func.name}`
                            );
                        }
                    }
                }
            }
        }

          // Phase 3: demotion pass. If a view/pure function calls a state-modifying function,
          // remove view/pure because v0.4 checked constant/view less strictly.
        this.demoteInvalidViewFunctions(allFunctions);
    }

    /**
      * Phase 3: remove view/pure when a view/pure function calls a non-view function.
      *
      * In v0.4, a view (= constant) function could still compile even if it called
      * a state-modifying function, but v0.5 enforces this strictly, so invalid
      * view/pure markings must be removed.
     */
    private demoteInvalidViewFunctions(allFunctions: Map<number, FunctionDefinition>): void {
        let changed = true;
        let iterations = 0;
        const MAX_ITERATIONS = 10;

        while (changed && iterations < MAX_ITERATIONS) {
            changed = false;
            iterations++;

            for (const [, func] of allFunctions) {
                if (func.stateMutability !== 'view' && func.stateMutability !== 'pure') {
                    continue;
                }
                if (!func.vBody) continue;

                // If this function itself contains state modification.
                if (this.hasStateModification(func)) {
                    (func as any).stateMutability = 'nonpayable';
                    changed = true;
                    console.log(
                        `[APPLIED] ConstantToViewUpgrader: removed view/pure from ${func.name}` +
                        ` (contains state modification)`
                    );
                    continue;
                }

                // If this function's modifiers include state modification.
                // For example, a modifier that performs delegatecall is not compatible with view/pure.
                if (this.modifierHasStateModification(func)) {
                    (func as any).stateMutability = 'nonpayable';
                    changed = true;
                    console.log(
                        `[APPLIED] ConstantToViewUpgrader: removed view/pure from ${func.name}` +
                        ` (modifier contains state modification)`
                    );
                    continue;
                }

                // If any called function is non-view/pure.
                const calledFuncs = this.findCalledFunctions(func, allFunctions);
                let shouldDemote = false;
                for (const calledFunc of calledFuncs) {
                    if (calledFunc.stateMutability !== 'view' && 
                        calledFunc.stateMutability !== 'pure') {
                        shouldDemote = true;
                        break;
                    }
                }

                if (shouldDemote) {
                    (func as any).stateMutability = 'nonpayable';
                    changed = true;
                    console.log(
                        `[APPLIED] ConstantToViewUpgrader: removed view/pure from ${func.name}` +
                        ` (calls a non-view function)`
                    );
                }
            }
        }
    }

    /**
     * Find other functions called by a function.
     */
    private findCalledFunctions(
        func: FunctionDefinition,
        allFunctions: Map<number, FunctionDefinition>
    ): FunctionDefinition[] {
        const result: FunctionDefinition[] = [];
        const visited = new Set<number>();
        this.walkForCalls(func, allFunctions, result, visited);
        return result;
    }

    private walkForCalls(
        node: ASTNode,
        allFunctions: Map<number, FunctionDefinition>,
        result: FunctionDefinition[],
        visited: Set<number>
    ): void {
        if (node instanceof FunctionCall) {
            const callee = node.vExpression;
            if (callee instanceof Identifier && callee.referencedDeclaration > 0) {
                const target = allFunctions.get(callee.referencedDeclaration);
                if (target && !visited.has(target.id)) {
                    visited.add(target.id);
                    result.push(target);
                }
            }

            if (callee instanceof MemberAccess) {
                const referencedDeclaration = (callee as any).referencedDeclaration;
                if (typeof referencedDeclaration === 'number' && referencedDeclaration > 0) {
                    const target = allFunctions.get(referencedDeclaration);
                    if (target && !visited.has(target.id)) {
                        visited.add(target.id);
                        result.push(target);
                    }
                }
            }
        }

        for (const child of node.children) {
            this.walkForCalls(child, allFunctions, result, visited);
        }
    }

    /**
        * Check whether the function's modifiers include state modification.
        * Examples include modifiers that use delegatecall or inline assembly.
     */
    private modifierHasStateModification(func: FunctionDefinition): boolean {
        const modifiers = func.vModifiers;
        if (!modifiers || !Array.isArray(modifiers)) {
            return false;
        }
        for (const modInvocation of modifiers) {
            try {
                const modDef = modInvocation.vModifier;
                if (modDef instanceof ModifierDefinition && modDef.vBody) {
                    if (this.hasStateModification(modDef.vBody)) {
                        return true;
                    }
                }
            } catch {
                // Skip when vModifier cannot be resolved.
            }
        }
        return false;
    }

    /**
     * Check whether the node contains a state-modifying pattern.
     *
     * Detected patterns:
     * - .transfer() / .send() calls
     * - selfdestruct / suicide
     * - assignments to state variables (Assignment)
     * - external function calls (function calls via MemberAccess)
     * - low-level calls (call, delegatecall, staticcall)
     * - emit (event emission)
     * - the delete operator (deleting state variables)
     */
    private hasStateModification(node: ASTNode): boolean {
        // Treat inline assembly as state-modifying to stay on the safe side.
        if (node instanceof InlineAssembly) {
            return true;
        }

        if (node instanceof MemberAccess) {
            const member = node.memberName;
            if (member === 'transfer' || member === 'send') {
                return true;
            }
            // Low-level call.
            if (member === 'call' || member === 'delegatecall' || member === 'staticcall') {
                return true;
            }
            // .push() / .pop() on storage arrays.
            if (member === 'push' || member === 'pop') {
                return true;
            }
        }

        if (node instanceof Identifier) {
            if (node.name === 'selfdestruct' || node.name === 'suicide') {
                return true;
            }
        }

        // Detect assignments to state variables.
        if (node instanceof Assignment) {
            if (this.assignsToStateVariable(node)) {
                return true;
            }
        }

        // Delete operator.
        if (node instanceof UnaryOperation && node.operator === 'delete') {
            return true;
        }

        // External function call in the form contract.func().
        if (node instanceof FunctionCall) {
            const callee = node.vExpression;
            if (callee instanceof MemberAccess) {
                const memberName = callee.memberName;
                // Explicitly non-view/pure member calls.
                // Common state-modifying functions such as transferFrom and approve.
                if (memberName === 'transferFrom' || memberName === 'approve' ||
                    memberName === 'transfer' || memberName === 'send') {
                    return true;
                }
            }
            // Emit is represented as a FunctionCall with kind 'emit'.
            if ((node as any).kind === 'emit') {
                return true;
            }
        }

        for (const child of node.children) {
            if (this.hasStateModification(child)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Check whether an assignment updates a state variable.
     */
    private assignsToStateVariable(node: Assignment): boolean {
        const lhs = node.vLeftHandSide;

        // Direct state variable reference.
        if (lhs instanceof Identifier && lhs.referencedDeclaration > 0) {
            try {
                const refDecl = lhs.vReferencedDeclaration;
                if (refDecl instanceof VariableDeclaration && refDecl.stateVariable) {
                    return true;
                }
            } catch {
                // Ignore unresolved references.
            }
        }

        // MemberAccess case: struct.field = value, mapping[key] = value.
        // Member access on storage is highly likely to mutate state.
        if (lhs instanceof MemberAccess) {
            // Check whether typeString contains 'storage'.
            const lhsType = lhs.typeString || '';
            if (lhsType.includes('storage')) {
                return true;
            }
            // Check whether the root expression is a state variable.
            if (this.rootIsStateVariable(lhs)) {
                return true;
            }
        }

        return false;
    }

    /**
        * Check whether the root expression of a MemberAccess is a state variable.
     */
    private rootIsStateVariable(node: ASTNode): boolean {
        if (node instanceof Identifier && node.referencedDeclaration > 0) {
            try {
                const refDecl = node.vReferencedDeclaration;
                if (refDecl instanceof VariableDeclaration && refDecl.stateVariable) {
                    return true;
                }
            } catch {
                // Ignore unresolved references.
            }
        }
        if (node instanceof MemberAccess) {
            return this.rootIsStateVariable(node.vExpression);
        }
        return false;
    }

    /**
        * Determine whether the function can be `pure`.
     */
    private canBePure(node: FunctionDefinition): boolean {
        if (!node.vBody) {
            return false;
        }

        if (node.vBody.vStatements.length === 0) {
            return true;
        }

        return !this.hasStateAccess(node);
    }

    /**
        * Check whether the function accesses state variables.
     */
    private hasStateAccess(node: ASTNode): boolean {
        if (node instanceof Identifier && node.referencedDeclaration > 0) {
            try {
                const refDecl = node.vReferencedDeclaration;
                if (refDecl instanceof VariableDeclaration && refDecl.stateVariable) {
                    return true;
                }
            } catch {
                // Ignore unresolved vReferencedDeclaration values.
            }
        }

        if (node instanceof Identifier && node.name === 'this') {
            return true;
        }

        if (node instanceof Identifier) {
            if (node.name === 'block' || node.name === 'msg' || node.name === 'tx') {
                return true;
            }
        }

        if (node instanceof FunctionCall) {
            const callee = node.vExpression;
            if (callee instanceof MemberAccess) {
                return true;
            }
        }

        for (const child of node.children) {
            if (this.hasStateAccess(child)) {
                return true;
            }
        }

        return false;
    }

    private alignInheritedMutability(sourceUnit: SourceUnit, context: ASTContext): void {
        for (const contract of sourceUnit.vContracts) {
            const baseContracts = this.getAllBaseContracts(contract, context);
            if (baseContracts.length === 0) {
                continue;
            }

            for (const func of contract.vFunctions) {
                if (func.stateMutability === 'view' || func.stateMutability === 'pure') {
                    continue;
                }

                const sig = this.getFunctionSignature(func);
                for (const baseContract of baseContracts) {
                    for (const baseFunc of baseContract.vFunctions) {
                        if (this.getFunctionSignature(baseFunc) !== sig) {
                            continue;
                        }

                        if (baseFunc.stateMutability === 'view' || baseFunc.stateMutability === 'pure') {
                            (baseFunc as any).stateMutability = 'nonpayable';
                            if ((baseFunc as any).constant === true) {
                                (baseFunc as any).constant = false;
                            }
                            console.log(
                                `[APPLIED] ConstantToViewUpgrader: synchronized ${baseContract.name}.${baseFunc.name} to nonpayable` +
                                ` for override compatibility with ${contract.name}.${func.name}`
                            );
                        }
                    }
                }
            }
        }
    }

    private getAllBaseContracts(contract: ContractDefinition, context: ASTContext): ContractDefinition[] {
        const result: ContractDefinition[] = [];
        const visited = new Set<number>();

        const collect = (current: ContractDefinition): void => {
            for (const spec of current.vInheritanceSpecifiers) {
                const baseType = spec.vBaseType;
                const referencedDeclaration = (baseType as any).referencedDeclaration;
                if (typeof referencedDeclaration !== 'number' || visited.has(referencedDeclaration)) {
                    continue;
                }

                const resolved = context.locate(referencedDeclaration);
                if (resolved instanceof ContractDefinition) {
                    visited.add(resolved.id);
                    result.push(resolved);
                    collect(resolved);
                }
            }
        };

        collect(contract);
        return result;
    }

    private getFunctionSignature(func: FunctionDefinition): string {
        const paramTypes = func.vParameters.vParameters
            .map((param) => param.typeString || '')
            .join(',');

        return `${func.name}(${paramTypes})`;
    }
}
