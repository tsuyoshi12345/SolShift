/**
 * Event emit upgrader
 * Converts legacy event-call syntax (function-call style) to the newer emit form.
 *
 * Example conversions:
 *   Deposit(msg.sender, msg.value); → emit Deposit(msg.sender, msg.value);
 *   Transfer(from, to, amount);     → emit Transfer(from, to, amount);
 *
 * Background:
 * - Solidity 0.4.x: event calls used the same syntax as function calls
 * - Solidity 0.4.21+: the emit keyword was introduced (recommended)
 * - Solidity 0.8.x: the emit keyword is required
 *
 * AST difference:
 * - 0.4.x: ExpressionStatement { expression: FunctionCall(event) }
 * - 0.8.x: EmitStatement { eventCall: FunctionCall }
 */
import {
    ASTNode,
    ASTContext,
    ExpressionStatement,
    EmitStatement,
    FunctionCall
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Determine whether a FunctionCall is an event call.
 * If typeIdentifier contains 't_function_event', it is treated as an event.
 */
function isEventCall(functionCall: FunctionCall): boolean {
    // Check typeDescriptions on the FunctionCall expression.
    const expr = functionCall.vExpression;
    if (!expr) return false;

    // Check typeIdentifier in raw data first, which is the most reliable source.
    const rawExpr = (functionCall as any).raw?.expression || (expr as any).raw;
    if (rawExpr?.typeDescriptions?.typeIdentifier) {
        return rawExpr.typeDescriptions.typeIdentifier.includes('t_function_event');
    }

    // Fall back to checking typeDescriptions directly on vExpression.
    const typeDesc = (expr as any).typeDescriptions;
    if (typeDesc?.typeIdentifier) {
        return typeDesc.typeIdentifier.includes('t_function_event');
    }

    // Also check typeString as a fallback.
    const typeString = (expr as any).typeString || '';
    if (typeString.includes('event')) {
        return true;
    }

    return false;
}

/**
 * Convert an ExpressionStatement into an EmitStatement.
 * This changes the prototype to transform the class instance.
 */
function convertToEmitStatement(node: ExpressionStatement, functionCall: FunctionCall): void {
    // Switch the prototype to EmitStatement so ASTWriter picks the correct writer.
    Object.setPrototypeOf(node, EmitStatement.prototype);
    
    // Set properties to match the EmitStatement shape.
    (node as any).vEventCall = functionCall;
}

export class EmitEventUpgrader extends BaseASTUpgrader<ExpressionStatement> {
    readonly name = 'EmitEventUpgrader';
    readonly description = 'Add the emit keyword to event calls';

    isSupportedNode(node: ASTNode): node is ExpressionStatement {
        return node instanceof ExpressionStatement;
    }

    process(node: ExpressionStatement, context: ASTContext): void {
        // Skip if vExpression is not a FunctionCall.
        const expression = node.vExpression;
        if (!(expression instanceof FunctionCall)) {
            return;
        }

        // Check whether this is an event call.
        if (!isEventCall(expression)) {
            return;
        }

        // Convert the ExpressionStatement to an EmitStatement.
        convertToEmitStatement(node, expression);
        
        console.log(`[APPLIED] EmitEventUpgrader: Added the emit keyword to an event call`);
    }
}
