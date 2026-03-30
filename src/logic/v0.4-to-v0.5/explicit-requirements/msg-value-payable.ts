/**
 * Upgrader that adds payable to functions using msg.value
 *
 * In Solidity 0.5 and later, functions that use msg.value, including through
 * modifiers, must be marked payable.
 * In 0.4.x, msg.value could be accessed without payable,
 * but from 0.5.x onward this becomes a compilation error.
 *
 * Example transformation:
 *   function deposit() public { balances[msg.sender] += msg.value; }
 *   -> function deposit() public payable { balances[msg.sender] += msg.value; }
 *
 * Notes:
 *   - If msg.value is referenced inside a modifier definition, any function
 *     using that modifier must also become payable, per Solidity 0.5 rules.
 *   - When a function is changed to payable, the change is also propagated to
 *     matching base-contract or interface declarations to preserve override compatibility.
 */
import {
    ASTContext,
    ASTNode,
    FunctionDefinition,
    FunctionStateMutability,
    FunctionVisibility,
    MemberAccess,
    Identifier,
    ContractDefinition,
    ModifierDefinition,
    SourceUnit,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class MsgValuePayableUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'MsgValuePayableUpgrader';
    readonly description = 'Add the payable modifier to functions that use msg.value';

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Phase 1: collect functions that need payable.
        const functionsNeedingPayable: FunctionDefinition[] = [];
        this.collectFunctionsNeedingPayable(sourceUnit, functionsNeedingPayable);

        if (functionsNeedingPayable.length === 0) return;

        // Phase 2: update each function to payable and propagate the change to base declarations.
        const alreadyProcessed = new Set<number>();
        for (const func of functionsNeedingPayable) {
            this.makePayableWithPropagation(func, alreadyProcessed);
        }
    }

    /**
     * Recursively collect functions that need payable.
     */
    private collectFunctionsNeedingPayable(
        node: ASTNode,
        result: FunctionDefinition[]
    ): void {
        if (node instanceof FunctionDefinition) {
            if (this.needsPayable(node)) {
                result.push(node);
            }
        }
        for (const child of node.children) {
            this.collectFunctionsNeedingPayable(child, result);
        }
    }

    /**
     * Determine whether a function needs to be changed to payable.
     */
    private needsPayable(node: FunctionDefinition): boolean {
        // Skip functions that are already payable.
        if (node.stateMutability === FunctionStateMutability.Payable) {
            return false;
        }

        // Skip receive functions because they are always payable.
        if (node.kind === 'receive') {
            return false;
        }

        // Skip declarations without a body, such as interfaces.
        // Propagation to base declarations is handled in Phase 2.
        if (!node.vBody) {
            return false;
        }

        // Internal/private functions cannot be payable.
        if (node.visibility === FunctionVisibility.Internal || 
            node.visibility === FunctionVisibility.Private) {
            if (this.usesMsgValue(node)) {
                console.log(`[SKIPPED] MsgValuePayableUpgrader: cannot add payable to ${node.name} because it is internal/private`);
            }
            return false;
        }

        return this.usesMsgValue(node);
    }

    /**
     * Change the function to payable and propagate the change to matching base declarations.
     */
    private makePayableWithPropagation(
        func: FunctionDefinition,
        alreadyProcessed: Set<number>
    ): void {
        if (alreadyProcessed.has(func.id)) return;
        alreadyProcessed.add(func.id);

        func.stateMutability = FunctionStateMutability.Payable;

        // Propagate payable to matching functions in base contracts.
        const parent = func.parent;
        if (!(parent instanceof ContractDefinition)) return;

        const funcSig = this.getFunctionSignature(func);

        try {
            const baseContracts = parent.vLinearizedBaseContracts;
            if (!baseContracts) return;

            for (const base of baseContracts) {
                if (base.id === parent.id) continue;
                for (const member of base.children) {
                    if (member instanceof FunctionDefinition &&
                        this.getFunctionSignature(member) === funcSig &&
                        member.stateMutability !== FunctionStateMutability.Payable) {
                        if (!alreadyProcessed.has(member.id)) {
                            alreadyProcessed.add(member.id);
                            member.stateMutability = FunctionStateMutability.Payable;
                            console.log(
                                `[APPLIED] MsgValuePayableUpgrader: propagated payable to ${base.name}.${member.name} for override compatibility`
                            );
                        }
                    }
                }
            }
        } catch {
            // Skip when vLinearizedBaseContracts cannot be resolved.
        }
    }

    /**
     * Check whether msg.value is used in the function body or in any applied modifier definition.
     */
    private usesMsgValue(funcDef: FunctionDefinition): boolean {
        // 1. Check for msg.value inside the function body.
        if (funcDef.vBody && this.containsMsgValue(funcDef.vBody)) {
            return true;
        }

        // 2. Check for msg.value inside modifier definitions.
        for (const modInvocation of funcDef.vModifiers) {
            try {
                const modDef = modInvocation.vModifier;
                if (modDef && modDef instanceof ModifierDefinition && 
                    modDef.vBody && this.containsMsgValue(modDef.vBody)) {
                    return true;
                }
            } catch {
                // Skip unresolved modifier definitions.
            }
        }

        return false;
    }

    /**
     * Build a function signature string from the name and parameter types.
     */
    private getFunctionSignature(func: FunctionDefinition): string {
        const paramTypes = func.vParameters.vParameters
            .map(p => p.typeString || '')
            .join(',');
        return `${func.name}(${paramTypes})`;
    }

    /**
     * Recursively check whether an AST node contains a reference to msg.value.
     */
    private containsMsgValue(node: ASTNode): boolean {
        if (node instanceof MemberAccess && node.memberName === 'value') {
            const expr = node.vExpression;
            if (expr instanceof Identifier && expr.name === 'msg') {
                return true;
            }
        }

        for (const child of node.children) {
            if (this.containsMsgValue(child)) {
                return true;
            }
        }

        return false;
    }
}
