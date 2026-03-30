/**
 * StateMutabilityInheritanceUpgrader
 * 
 * v0.6 -> v0.7: inheritance restrictions for state mutability
 * 
 * Starting with Solidity 0.7.0, overriding functions may restrict state
 * mutability during inheritance:
 * - default (unspecified) -> may be overridden as view or pure
 * - view -> may be overridden as pure
 * - public state variables are treated as view, or pure when constant
 * 
 * Mutability hierarchy from looser to stricter:
 *   payable     : can receive ETH and modify state
 *   default     : can modify state
 *   view        : may only read state, not write it
 *   pure        : may not read or write state, computation only
 * 
 * This upgrader:
 * 1. Checks mutability for functions in inheritance relationships
 * 2. Detects functions that can be changed to stricter mutability
 * 3. Analyzes function bodies and proposes/applies the best mutability
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    FunctionStateMutability,
    StateVariableVisibility,
    VariableDeclaration,
    Identifier,
    MemberAccess,
    FunctionCall,
    Assignment,
    IndexAccess
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Mutability levels. Larger numbers mean stricter mutability.
 */
export enum MutabilityLevel {
    Payable = 0,
    NonPayable = 1,  // default
    View = 2,
    Pure = 3
}

export class StateMutabilityInheritanceUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'StateMutabilityInheritanceUpgrader';
    readonly description = 'Validate state mutability during inheritance and optimize to stricter mutability when possible';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    /**
     * Only SourceUnit nodes are supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process all contracts inside a SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Get contract definitions.
        const contracts = sourceUnit.getChildrenBySelector(
            () => true
        ).filter((n): n is ContractDefinition => n instanceof ContractDefinition);

        for (const contract of contracts) {
            this.processContract(contract, context);
        }
    }

    /**
     * Process functions inside a contract.
     */
    private processContract(contract: ContractDefinition, context: ASTContext): void {
        // Get function definitions.
        const functions = contract.vFunctions;

        for (const func of functions) {
            // For overriding functions, check mutability.
            if (this.isOverrideFunction(func)) {
                this.checkAndOptimizeMutability(func, contract, context);
            } else {
                // Also check whether non-overriding functions can be optimized.
                this.optimizeMutabilityIfPossible(func, context);
            }
        }
    }

    /**
     * Check whether a function is an override.
     */
    private isOverrideFunction(func: FunctionDefinition): boolean {
        return func.vOverrideSpecifier !== undefined;
    }

    /**
     * Check and optimize mutability for overriding functions.
     */
    private checkAndOptimizeMutability(
        func: FunctionDefinition,
        contract: ContractDefinition,
        context: ASTContext
    ): void {
        const currentLevel = this.getMutabilityLevel(func.stateMutability);
        const analyzedLevel = this.analyzeFunctionMutability(func);

        // Optimize when body analysis shows a stricter mutability is valid.
        if (analyzedLevel > currentLevel) {
            this.upgradeMutability(func, analyzedLevel);
        }
    }

    /**
     * Optimize function mutability when possible.
     */
    private optimizeMutabilityIfPossible(func: FunctionDefinition, context: ASTContext): void {
        // receive and fallback are special functions and are excluded from
        // mutability optimization.
        // - receive(): external payable, fixed as payable
        // - fallback(): external payable, fixed as payable
        if (!func.name || func.name === 'receive' || func.name === 'fallback') {
            return;
        }

        // Do not change virtual functions because child contracts may rely on them.
        if (func.virtual) {
            return;
        }

        // Skip functions without bodies, such as interface declarations.
        if (!func.vBody) {
            return;
        }

        const currentLevel = this.getMutabilityLevel(func.stateMutability);
        const analyzedLevel = this.analyzeFunctionMutability(func);

        // Optimize when body analysis shows a stricter mutability is valid.
        if (analyzedLevel > currentLevel) {
            this.upgradeMutability(func, analyzedLevel);
        }
    }

    /**
     * Analyze a function body and determine its mutability.
     */
    private analyzeFunctionMutability(func: FunctionDefinition): MutabilityLevel {
        // Keep the current mutability when the function has no body.
        if (!func.vBody) {
            return this.getMutabilityLevel(func.stateMutability);
        }

        let readsState = false;
        let writesState = false;
        let minRequiredLevel = MutabilityLevel.Pure;

        // Walk all nodes inside the function body.
        const allNodes = func.vBody.getChildrenBySelector(() => true);

        for (const node of allNodes) {
            // Check for state writes.
            if (this.isStateWrite(node, func)) {
                writesState = true;
            }
            // Check for state reads.
            if (this.isStateRead(node, func)) {
                readsState = true;
            }
            // Check for external calls.
            if (this.isExternalCall(node)) {
                readsState = true; // External calls require at least view.
            }
            // Check mutability requirements of internal function calls.
            const internalCallLevel = this.getInternalCallMutabilityLevel(node);
            if (internalCallLevel < minRequiredLevel) {
                minRequiredLevel = internalCallLevel;
            }
        }

        // Determine the resulting mutability level.
        let analyzedLevel: MutabilityLevel;
        if (writesState) {
            // Whether the function is payable is determined by the signature.
            analyzedLevel = func.stateMutability === FunctionStateMutability.Payable
                ? MutabilityLevel.Payable
                : MutabilityLevel.NonPayable;
        } else if (readsState) {
            analyzedLevel = MutabilityLevel.View;
        } else {
            analyzedLevel = MutabilityLevel.Pure;
        }
        
        // Compare against the level required by internal calls and keep the
        // looser one when necessary. If an internal call requires NonPayable,
        // the function cannot be pure or view.
        return Math.min(analyzedLevel, minRequiredLevel) as MutabilityLevel;
    }
    
    /**
     * Get the mutability level required by an internal function call.
     */
    private getInternalCallMutabilityLevel(node: ASTNode): MutabilityLevel {
        if (node instanceof FunctionCall) {
            const expr = node.vExpression;
            // Internal function call via direct Identifier.
            if (expr instanceof Identifier) {
                const refDecl = expr.vReferencedDeclaration;
                if (refDecl instanceof FunctionDefinition) {
                    return this.getMutabilityLevel(refDecl.stateMutability);
                }
            }
        }
        return MutabilityLevel.Pure; // No restriction if this is not a function call.
    }

    /**
     * Check whether a node writes to a state variable.
     */
    private isStateWrite(node: ASTNode, func: FunctionDefinition): boolean {
        // Check assignments.
        if (node instanceof Assignment) {
            const left = node.vLeftHandSide;
            // Direct assignment to a state variable.
            if (left instanceof Identifier) {
                const refDecl = left.vReferencedDeclaration;
                if (refDecl instanceof VariableDeclaration && refDecl.stateVariable) {
                    return true;
                }
            }
            // Assignment through member access, such as this.xxx = ...
            if (left instanceof MemberAccess) {
                return this.isMemberAccessToStateVariable(left);
            }
            // Assignment through IndexAccess, such as mapping[key] = ... or array[i] = ...
            if (left instanceof IndexAccess) {
                return this.isIndexAccessToStateVariable(left);
            }
        }
        return false;
    }

    /**
     * Check whether an IndexAccess refers to a state variable.
     * Handles cases such as balanceOf[addr] and allowance[addr1][addr2].
     */
    private isIndexAccessToStateVariable(indexAccess: IndexAccess): boolean {
        let base: ASTNode = indexAccess;
        // Walk nested IndexAccess nodes, such as allowance[a][b].
        while (base instanceof IndexAccess) {
            base = base.vBaseExpression;
        }
        // If the base is an Identifier, check whether it is a state variable.
        if (base instanceof Identifier) {
            const refDecl = base.vReferencedDeclaration;
            if (refDecl instanceof VariableDeclaration && refDecl.stateVariable) {
                return true;
            }
        }
        // MemberAccess case, such as this.balanceOf[addr].
        if (base instanceof MemberAccess) {
            return this.isMemberAccessToStateVariable(base);
        }
        return false;
    }

    /**
     * Check whether a node reads from a state variable.
     */
    private isStateRead(node: ASTNode, func: FunctionDefinition): boolean {
        if (node instanceof Identifier) {
            const refDecl = node.vReferencedDeclaration;
            if (refDecl instanceof VariableDeclaration && refDecl.stateVariable) {
                // If it is not on the left-hand side of an assignment, treat it as a read.
                const parent = node.parent;
                if (parent instanceof Assignment && parent.vLeftHandSide === node) {
                    return false; // Writes are not reads.
                }
                // Also skip cases where it is the base of an IndexAccess on the left-hand side.
                if (parent instanceof IndexAccess) {
                    let current: ASTNode = parent;
                    while (current.parent instanceof IndexAccess) {
                        current = current.parent;
                    }
                    if (current.parent instanceof Assignment && 
                        (current.parent as Assignment).vLeftHandSide === current) {
                        return false;
                    }
                }
                return true;
            }
        }
        // State-variable reads through IndexAccess, such as balanceOf[addr].
        if (node instanceof IndexAccess) {
            // Treat it as a read if it is not on the left-hand side of an assignment.
            const parent = node.parent;
            if (parent instanceof Assignment && parent.vLeftHandSide === node) {
                return false;
            }
            return this.isIndexAccessToStateVariable(node);
        }
        // Global variables such as block.timestamp and msg.sender.
        if (node instanceof MemberAccess) {
            const expr = node.vExpression;
            if (expr instanceof Identifier) {
                const name = expr.name;
                if (['block', 'msg', 'tx'].includes(name)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Check whether a node performs an external call.
     * Internal function calls are not considered external calls.
     */
    private isExternalCall(node: ASTNode): boolean {
        if (node instanceof FunctionCall) {
            const expr = node.vExpression;
            
            // Internal function calls via direct Identifier are not external calls.
            if (expr instanceof Identifier) {
                const refDecl = expr.vReferencedDeclaration;
                // References to FunctionDefinition are internal calls.
                if (refDecl instanceof FunctionDefinition) {
                    return false;
                }
            }
            
            // Calls to external contracts via MemberAccess.
            if (expr instanceof MemberAccess) {
                const memberExpr = expr.vExpression;
                // Low-level calls such as address.call and address.transfer.
                const memberName = expr.memberName;
                if (['call', 'delegatecall', 'staticcall', 'transfer', 'send'].includes(memberName)) {
                    return true;
                }
                // External contract function calls.
                // this.xxx() is treated as an internal call.
                if (memberExpr instanceof Identifier && memberExpr.name === 'this') {
                    return false;
                }
            }
        }
        return false;
    }

    /**
     * Check whether a member access refers to a state variable.
     */
    private isMemberAccessToStateVariable(access: MemberAccess): boolean {
        const expr = access.vExpression;
        if (expr instanceof Identifier && expr.name === 'this') {
            return true; // this.xxx is very likely a state variable.
        }
        return false;
    }

    /**
     * Convert FunctionStateMutability to MutabilityLevel.
     */
    getMutabilityLevel(mutability: FunctionStateMutability): MutabilityLevel {
        switch (mutability) {
            case FunctionStateMutability.Payable:
                return MutabilityLevel.Payable;
            case FunctionStateMutability.Pure:
                return MutabilityLevel.Pure;
            case FunctionStateMutability.View:
                return MutabilityLevel.View;
            default:
                return MutabilityLevel.NonPayable;
        }
    }

    /**
     * Convert MutabilityLevel to FunctionStateMutability.
     */
    levelToMutability(level: MutabilityLevel): FunctionStateMutability {
        switch (level) {
            case MutabilityLevel.Payable:
                return FunctionStateMutability.Payable;
            case MutabilityLevel.Pure:
                return FunctionStateMutability.Pure;
            case MutabilityLevel.View:
                return FunctionStateMutability.View;
            default:
                return FunctionStateMutability.NonPayable;
        }
    }

    /**
     * Upgrade a function's mutability.
     */
    private upgradeMutability(func: FunctionDefinition, newLevel: MutabilityLevel): void {
        const newMutability = this.levelToMutability(newLevel);
        (func as any).stateMutability = newMutability;
    }

    /**
     * Get a string representation of the mutability level.
     */
    static getMutabilityString(level: MutabilityLevel): string {
        switch (level) {
            case MutabilityLevel.Payable:
                return 'payable';
            case MutabilityLevel.Pure:
                return 'pure';
            case MutabilityLevel.View:
                return 'view';
            default:
                return '(default)';
        }
    }

    /**
     * Compare two mutability levels.
     * @returns Positive if a is stricter, negative if b is stricter, 0 if equal.
     */
    static compareMutability(a: MutabilityLevel, b: MutabilityLevel): number {
        return a - b;
    }

    /**
     * Check whether a child's mutability is a valid override of the parent's.
     */
    static isValidOverride(parentLevel: MutabilityLevel, childLevel: MutabilityLevel): boolean {
        // A child must have the same mutability as the parent or a stricter one.
        return childLevel >= parentLevel;
    }
}

/**
 * Result of a mutability comparison.
 */
export interface MutabilityComparisonResult {
    /** Parent mutability level. */
    parentLevel: MutabilityLevel;
    /** Child mutability level. */
    childLevel: MutabilityLevel;
    /** Whether the override is valid. */
    isValid: boolean;
    /** Recommended mutability level. */
    recommendedLevel?: MutabilityLevel;
    /** Message. */
    message: string;
}

/**
 * Utility function to check mutability rules.
 */
export function checkMutabilityOverride(
    parentMutability: string,
    childMutability: string
): MutabilityComparisonResult {
    const parentLevel = stringToMutabilityLevel(parentMutability);
    const childLevel = stringToMutabilityLevel(childMutability);
    const isValid = StateMutabilityInheritanceUpgrader.isValidOverride(parentLevel, childLevel);

    let message: string;
    let recommendedLevel: MutabilityLevel | undefined;

    if (isValid) {
        if (childLevel > parentLevel) {
            message = `VALID: ${parentMutability} -> ${childMutability} (override to stricter mutability)`;
        } else {
            message = `VALID: ${parentMutability} -> ${childMutability} (same mutability)`;
        }
    } else {
        message = `INVALID: ${parentMutability} -> ${childMutability} (cannot override with looser mutability)`;
        recommendedLevel = parentLevel;
    }

    return {
        parentLevel,
        childLevel,
        isValid,
        recommendedLevel,
        message
    };
}

/**
 * Convert a string to MutabilityLevel.
 */
export function stringToMutabilityLevel(mutability: string): MutabilityLevel {
    switch (mutability.toLowerCase()) {
        case 'payable':
            return MutabilityLevel.Payable;
        case 'pure':
            return MutabilityLevel.Pure;
        case 'view':
            return MutabilityLevel.View;
        default:
            return MutabilityLevel.NonPayable;
    }
}
