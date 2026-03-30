/**
 * Non-compile-time constant upgrader
 *
 * As of Solidity 0.5, the constant modifier can only be used for values
 * that can be determined at compile time, such as literals or references to other constants.
 * Variables initialized from dynamic values such as block.number, now, or function calls
 * must have constant removed.
 *
 * Original change note:
 *   The value of a constant variable must be a compile-time constant.
 *
 * Transformation examples:
 *   uint constant x = block.number;    → uint x = block.number;
 *   uint constant y = now;             → uint y = now;
 *   uint constant z = foo();           → uint z = foo();
 *   uint constant a = msg.value;       → uint a = msg.value;
 *
 * Preserved cases (compile-time constants):
 *   uint constant MAX = 100;           → uint constant MAX = 100;
 *   string constant NAME = "test";     → string constant NAME = "test";
 *   uint constant CALC = 10 * 2;       → uint constant CALC = 10 * 2;
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *       "The value of a constant variable is required to be a compile-time constant"
 */
import {
    ASTContext,
    ASTNode,
    VariableDeclaration,
    Expression,
    Literal,
    Identifier,
    BinaryOperation,
    UnaryOperation,
    TupleExpression,
    MemberAccess,
    FunctionCall,
    Mutability
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Determine whether an expression is a compile-time constant.
 * @param expr - Expression to check
 * @returns True if the expression is a compile-time constant
 */
function isCompileTimeConstant(expr: Expression | undefined): boolean {
    if (!expr) {
        return false;
    }

    // Literal values are always compile-time constants.
    if (expr instanceof Literal) {
        return true;
    }

    // For identifiers, check whether the referenced declaration is constant.
    if (expr instanceof Identifier) {
        // References to globals such as block, msg, and tx are not compile-time constants.
        const name = expr.name;
        const nonConstantGlobals = [
            'block', 'msg', 'tx', 'now', 'this', 'super',
            'gasleft', 'blockhash',
            'ecrecover', 'addmod', 'mulmod', 'selfdestruct', 'suicide'
        ];
        if (nonConstantGlobals.includes(name)) {
            return false;
        }
        
        // Resolve the referenced variable and inspect its constant-ness.
        try {
            const refDecl = expr.vReferencedDeclaration;
            if (refDecl instanceof VariableDeclaration) {
                // The declaration is constant only if its initializer is also compile-time constant.
                if (refDecl.constant && refDecl.vValue) {
                    return isCompileTimeConstant(refDecl.vValue);
                }
                return refDecl.constant;
            }
        } catch {
            // If resolution fails, conservatively treat it as non-constant.
            return false;
        }
        
        return true; // Treat plain identifiers as constant for now.
    }

    // Binary operations are constant when both operands are constant.
    if (expr instanceof BinaryOperation) {
        return isCompileTimeConstant(expr.vLeftExpression) && 
               isCompileTimeConstant(expr.vRightExpression);
    }

    // Unary operations are constant when the operand is constant.
    if (expr instanceof UnaryOperation) {
        return isCompileTimeConstant(expr.vSubExpression);
    }

    // Tuple expressions are constant when all components are constant.
    if (expr instanceof TupleExpression) {
        return expr.vOriginalComponents.every(comp => 
            comp === null || isCompileTimeConstant(comp)
        );
    }

    // Handle member access such as block.number or msg.sender.
    if (expr instanceof MemberAccess) {
        const baseExpr = expr.vExpression;
        
        // block.*, msg.*, and tx.* are not constant.
        if (baseExpr instanceof Identifier) {
            const baseName = baseExpr.name;
            if (['block', 'msg', 'tx'].includes(baseName)) {
                return false;
            }
        }
        
        // A typeString starting with "type(...)" may indicate a compile-time type expression.
        if (expr.typeString.startsWith('type(')) {
            return true;
        }
        
        // Treat all other member access as non-constant.
        return false;
    }

    // Function calls are generally non-constant.
    // Type conversions may still be constant, and certain hash functions can be constant with literal arguments.
    if (expr instanceof FunctionCall) {
        // For type conversions, every argument must be compile-time constant.
        if (expr.kind === 'typeConversion') {
            return expr.vArguments.every(arg => isCompileTimeConstant(arg));
        }

        // keccak256/sha256/ripemd160 with literal arguments can be compile-time constants.
        // Example: keccak256("script_exec_permissions") can be used in a constant.
        if (expr.vExpression instanceof Identifier) {
            const funcName = expr.vExpression.name;
            const compileTimeHashFunctions = ['keccak256', 'sha256', 'ripemd160'];
            if (compileTimeHashFunctions.includes(funcName)) {
                return expr.vArguments.every(arg => isCompileTimeConstant(arg));
            }
        }

        return false;
    }

    // Treat all other expressions as non-constant.
    return false;
}

export class NonCompileTimeConstantUpgrader extends BaseASTUpgrader<VariableDeclaration> {
    readonly name = 'NonCompileTimeConstantUpgrader';
    readonly description = 'Remove constant from non-compile-time constant variables';

    // Track variables that were modified.
    private modifiedVariables: Set<number> = new Set();

    /**
     * Support VariableDeclaration nodes.
     */
    isSupportedNode(node: ASTNode): node is VariableDeclaration {
        return node instanceof VariableDeclaration;
    }

    /**
     * Remove constant from variables whose values are not compile-time constants.
     */
    process(node: VariableDeclaration, context: ASTContext): void {
        // Skip non-constant variables.
        if (!node.constant) {
            return;
        }

        // Skip non-state variables; local constants are usually not the issue here.
        if (!node.stateVariable) {
            return;
        }

        // Skip declarations without an initializer.
        if (!node.vValue) {
            return;
        }

        // Check whether the initializer is a compile-time constant.
        if (isCompileTimeConstant(node.vValue)) {
            // No change is needed for compile-time constants.
            return;
        }

        // Remove constant.
        node.constant = false;
        
        // Update mutability as well (constant → mutable).
        if (node.mutability === Mutability.Constant) {
            node.mutability = Mutability.Mutable;
        }

        this.modifiedVariables.add(node.id);

        console.log(
            `NonCompileTimeConstantUpgrader: Removed 'constant' from '${node.name}' ` +
            `(non-compile-time constant value detected)`
        );
    }

    /**
        * Check whether any modifications were made.
     */
    hasModifications(): boolean {
        return this.modifiedVariables.size > 0;
    }

    /**
        * Get the list of modified variable IDs.
     */
    getModifiedVariableIds(): number[] {
        return Array.from(this.modifiedVariables);
    }

    /**
     * Reset internal state.
     */
    reset(): void {
        this.modifiedVariables.clear();
    }
}

// Export utility functions.
export { isCompileTimeConstant };
