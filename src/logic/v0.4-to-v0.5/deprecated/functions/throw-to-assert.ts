/**
 * throw → assert(false) upgrader
 *
 * Since `throw` was removed in Solidity 0.5 and later,
 * this converts legacy 0.4-style `throw;` statements to `assert(false);`.
 */
import {
    ASTContext,
    ASTNode,
    ExpressionStatement,
    FunctionCall,
    FunctionCallKind,
    Identifier,
    Literal,
    LiteralKind,
    Throw
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class ThrowToAssertUpgrader extends BaseASTUpgrader<Throw> {
    readonly name = 'ThrowToAssertUpgrader';
    readonly description = 'Convert throw to assert(false)';

    isSupportedNode(node: ASTNode): node is Throw {
        return node instanceof Throw;
    }

    process(node: Throw, context: ASTContext): void {
        // Allocate IDs based on context.lastId.
        let nextId = context.lastId + 1;

        // Create the assert identifier (builtin, so referencedDeclaration is -1).
        const assertIdentifier = new Identifier(
            nextId++,
            node.src,
            'function (bool) pure',
            undefined,
            'assert',
            -1
        );
        context.register(assertIdentifier);

        // Create the false literal.
        const falseLiteral = new Literal(
            nextId++,
            node.src,
            'bool',
            't_bool',
            LiteralKind.Bool,
            '0',
            'false'
        );
        context.register(falseLiteral);

        // Create the assert(false) call.
        const assertCall = new FunctionCall(
            nextId++,
            node.src,
            'tuple()',
            undefined,
            FunctionCallKind.FunctionCall,
            assertIdentifier,
            [falseLiteral]
        );
        context.register(assertCall);

        // Convert the Throw node into an ExpressionStatement in place.
        Object.setPrototypeOf(node, ExpressionStatement.prototype);
        (node as any).vExpression = assertCall;
        
        console.log(`[APPLIED] ThrowToAssertUpgrader: throw → assert(false)`);
    }
}
