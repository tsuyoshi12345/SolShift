/**
 * suicide() → selfdestruct() upgrader
 *
 * Replaces `suicide`, which was removed in Solidity 0.5 and later, with `selfdestruct`.
 *
 * Note: the argument to selfdestruct must be of type address payable.
 * However, payable() casts were introduced in Solidity 0.6, so
 * this 0.4→0.5 upgrader only renames the call.
 *
 * Conversion to address payable is handled by AddressPayableUpgrader,
 * which changes declarations of values passed to selfdestruct from address to address payable.
 */
import {
    ASTContext,
    ASTNode,
    FunctionCall,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class SuicideToSelfdestructUpgrader extends BaseASTUpgrader<FunctionCall> {
    readonly name = 'SuicideToSelfdestructUpgrader';
    readonly description = 'Replace suicide() with selfdestruct()';

    isSupportedNode(node: ASTNode): node is FunctionCall {
        return node instanceof FunctionCall;
    }

    process(node: FunctionCall, _context: ASTContext): void {
        const expr = node.vExpression;
        if (!(expr instanceof Identifier)) return;
        if (expr.name !== 'suicide') return;

        // Rename to selfdestruct.
        expr.name = 'selfdestruct';

        // Also replace it in type metadata.
        const currentType = (expr as any).typeString;
        if (typeof currentType === 'string') {
            (expr as any).typeString = currentType.replace(/suicide/g, 'selfdestruct');
        }

        const typeDesc = (expr as any).typeDescriptions;
        if (typeDesc) {
            if (typeof typeDesc.typeString === 'string') {
                typeDesc.typeString = typeDesc.typeString.replace(/suicide/g, 'selfdestruct');
            }
            if (typeof typeDesc.typeIdentifier === 'string') {
                typeDesc.typeIdentifier = typeDesc.typeIdentifier.replace(/suicide/g, 'selfdestruct');
            }
        }

        console.log(`[APPLIED] SuicideToSelfdestructUpgrader: suicide() → selfdestruct()`);

        // Note: payable() wrapping uses Solidity 0.6+ syntax, so it is not applied here.
        // AddressPayableUpgrader updates variable declarations to address payable instead.
        //
        // msg.sender is address payable in 0.5.x, so it needs no conversion.
        // State variables or parameters of type address that are passed to selfdestruct
        // must have their declarations changed to address payable.
    }
}
