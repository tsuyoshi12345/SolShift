/**
 * State Variable Mutability Upgrader
 *
 * Since Solidity 0.6.5, the immutable keyword has been introduced:
 * - constant: value is determined at compile time (literals only)
 * - immutable: value is determined at deployment time (can be set in the constructor)
 *
 * Conversion rules:
 * - constant with a literal initializer -> keep as constant
 * - constant with a constructor argument or function call initializer -> immutable
 * - constant without an initializer -> immutable (expected to be set in the constructor)
 *
 * Conversion examples:
 *   uint256 constant MAX = 100;              -> uint256 constant MAX = 100;      (literal)
 *   address constant OWNER = msg.sender;     -> address immutable OWNER;         (runtime value)
 *   uint256 constant VALUE;                  -> uint256 immutable VALUE;         (no initializer)
 *
 * Note: This is a new feature in Solidity 0.6.5, but it is not part of the
 *       breaking changes. As a non-breaking enhancement, it can be applied
 *       manually when needed.
 *       Usage: enable with the --upgraders=immutable option
 */
import {
    VariableDeclaration,
    Literal,
    TupleExpression,
    UnaryOperation,
    BinaryOperation,
    Identifier,
    FunctionCall,
    ElementaryTypeNameExpression,
    ASTNode,
    ASTContext
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

// Set of constant variables, used to resolve recursive constant references.
const constantVariables = new Set<number>();

/**
 * Determine whether an expression is a compile-time constant
 * (a literal or an operation on literals).
 */
function isCompileTimeConstant(expr: ASTNode | undefined, context?: ASTContext): boolean {
    if (!expr) {
        return false;
    }

    // Literal values: numbers, strings, booleans, addresses.
    if (expr instanceof Literal) {
        return true;
    }

    // Tuple expression (parenthesized expression).
    if (expr instanceof TupleExpression) {
        const components = expr.vComponents || expr.vOriginalComponents;
        return components.every(c => c === null || isCompileTimeConstant(c, context));
    }

    // Unary operation such as -x or !x.
    if (expr instanceof UnaryOperation) {
        return isCompileTimeConstant(expr.vSubExpression, context);
    }

    // Binary operation such as x + y or x * y.
    if (expr instanceof BinaryOperation) {
        return isCompileTimeConstant(expr.vLeftExpression, context) && 
               isCompileTimeConstant(expr.vRightExpression, context);
    }

    // Identifier referencing another constant variable.
    if (expr instanceof Identifier) {
        // If referencedDeclaration points to a constant variable, it is constant.
        const refId = expr.referencedDeclaration;
        if (refId !== undefined && constantVariables.has(refId)) {
            return true;
        }
        // Otherwise, resolve the referenced declaration through the context.
        if (context && refId !== undefined) {
            const refNode = context.locate(refId);
            if (refNode instanceof VariableDeclaration && refNode.constant) {
                return true;
            }
        }
        return false;
    }

    // Type conversion such as address(0) or uint256(x).
    if (expr instanceof FunctionCall) {
        const funcExpr = expr.vExpression;
        // Type conversion like address(0) or uint256(0).
        if (funcExpr instanceof ElementaryTypeNameExpression) {
            // It remains constant if all arguments are compile-time constants.
            return expr.vArguments.every(arg => isCompileTimeConstant(arg, context));
        }
    }

    // Everything else, such as function calls, msg.sender, or block.timestamp,
    // is treated as a runtime value.
    return false;
}

/**
 * Determine whether a constant state variable should be converted to immutable.
 * - No initializer -> immutable (expected to be set in the constructor)
 * - Runtime initializer -> immutable
 * - Compile-time constant initializer -> keep as constant
 */
function shouldBeImmutable(node: VariableDeclaration, context: ASTContext): boolean {
    // Skip non-state variables and non-constant variables.
    if (!node.stateVariable || !node.constant) {
        return false;
    }

    // No initializer means it should become immutable.
    const initialValue = node.vValue;
    if (!initialValue) {
        return true;
    }

    // Non-compile-time initializers should become immutable.
    return !isCompileTimeConstant(initialValue, context);
}

export class ImmutableUpgrader extends BaseASTUpgrader<VariableDeclaration> {
    readonly name = 'ImmutableUpgrader';
    readonly description = 'Convert constant state variables to immutable or keep them constant as appropriate';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    isSupportedNode(node: ASTNode): node is VariableDeclaration {
        return node instanceof VariableDeclaration;
    }

    process(node: VariableDeclaration, context: ASTContext): void {
        // Process only constant state variables.
        if (!node.stateVariable || !node.constant) {
            return;
        }

        // Register this variable so other constant references can resolve it.
        constantVariables.add(node.id);

        // Decide whether it should be converted to immutable.
        if (shouldBeImmutable(node, context)) {
            // Disable constant and set mutability to immutable.
            (node as any).constant = false;
            (node as any).mutability = 'immutable';
            
            // Runtime initializers should be removed and moved into the constructor.
            // This upgrader deliberately stops short of doing that automatically,
            // because moving the value into the constructor is hard to automate safely.
        }
        // Compile-time constants remain unchanged.
    }
}

// Export helper functions for tests.
export { isCompileTimeConstant, shouldBeImmutable };
