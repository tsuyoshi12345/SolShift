/**
 * sha3() → keccak256() upgrader
 *
 * Replaces the deprecated builtin `sha3` with the preferred `keccak256` call.
 */
import {
    ASTContext,
    ASTNode,
    FunctionCall,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class Sha3ToKeccakUpgrader extends BaseASTUpgrader<FunctionCall> {
    readonly name = 'Sha3ToKeccakUpgrader';
    readonly description = 'Replace sha3() with keccak256()';

    isSupportedNode(node: ASTNode): node is FunctionCall {
        return node instanceof FunctionCall;
    }

    process(node: FunctionCall, _context: ASTContext): void {
        const expr = node.vExpression;
        if (!(expr instanceof Identifier)) return;

        if (expr.name !== 'sha3') return;

        // Rename to keccak256.
        expr.name = 'keccak256';

        // Replace sha3 in type metadata if present.
        const currentType = (expr as any).typeString;
        if (typeof currentType === 'string') {
            (expr as any).typeString = currentType.replace(/sha3/g, 'keccak256');
        }

        const typeDesc = (expr as any).typeDescriptions;
        if (typeDesc) {
            if (typeof typeDesc.typeString === 'string') {
                typeDesc.typeString = typeDesc.typeString.replace(/sha3/g, 'keccak256');
            }
            if (typeof typeDesc.typeIdentifier === 'string') {
                typeDesc.typeIdentifier = typeDesc.typeIdentifier.replace(/sha3/g, 'keccak256');
            }
        }
        
        console.log(`[APPLIED] Sha3ToKeccakUpgrader: sha3() → keccak256()`);
    }
}
