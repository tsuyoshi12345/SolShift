/**
 * NowDeprecationUpgrader
 *
 * v0.6 → v0.7: deprecation of the global variable `now`
 *
 * Change summary:
 * - The global variable `now` is deprecated and should be replaced with `block.timestamp`
 * - The standalone identifier `now` is overly generic for a global value and can suggest
 *   that it changes during transaction execution
 * - `block.timestamp` more accurately reflects that the value is just a block property
 *
 * Conversion examples:
 *   uint256 time = now;          → uint256 time = block.timestamp;
 *   if (now > deadline) { ... }  → if (block.timestamp > deadline) { ... }
 *   require(now <= expiry);      → require(block.timestamp <= expiry);
 *
 * AST transformation:
 * - Before: Identifier { name: 'now' }
 * - After: MemberAccess {
 *             memberName: 'timestamp', 
 *             vExpression: Identifier { name: 'block' } 
 *           }
 *
 * Notes:
 * - Deprecated in 0.7.0
 * - Removed completely in 0.8.0
 */
import {
    ASTNode,
    ASTContext,
    Identifier,
    MemberAccess,
    VariableDeclaration
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';
import { replaceChildInParent } from '../../helpers';

export class NowDeprecationUpgrader extends BaseASTUpgrader<Identifier> {
    readonly name = 'NowDeprecationUpgrader';
    readonly description = 'Replace the global variable now with block.timestamp because it is deprecated in 0.7.0';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    isSupportedNode(node: ASTNode): node is Identifier {
        if (!(node instanceof Identifier)) return false;
        return node.name === 'now';
    }

    process(node: Identifier, context: ASTContext): void {
        // Determine whether `now` refers to the global builtin:
        // - negative or undefined referencedDeclaration -> builtin
        // - even with a non-negative ID, treat it as builtin if the context does not
        //   resolve to an actual VariableDeclaration
        //   (this covers synthetic solc IDs and collisions with IDs registered during process())
        // - if the context resolves to a VariableDeclaration, it is user-defined and must be skipped
        const refDecl = node.referencedDeclaration;
        if (refDecl !== undefined && refDecl >= 0) {
            try {
                const resolved = context.locate(refDecl);
                if (resolved instanceof VariableDeclaration) return; // User-defined variable.
            } catch {
                // Failed to resolve it, so treat it as the builtin and continue.
            }
        }

        if (!node.parent) return;

        // Allocate new node IDs.
        let nextId = context.lastId + 1;

        // 1. Create the `block` Identifier.
        const blockIdentifier = new Identifier(
            nextId++,
            node.src,
            't_magic_block',
            't_magic_block',
            'block',
            -1  // Builtin global variable.
        );
        context.register(blockIdentifier);

        // 2. Create MemberAccess for block.timestamp.
        const memberAccess = new MemberAccess(
            nextId++,
            node.src,
            't_uint256',
            't_uint256',
            blockIdentifier,
            'timestamp',
            -1  // Builtin member.
        );
        context.register(memberAccess);

        // Set parent relationships.
        blockIdentifier.parent = memberAccess;
        memberAccess.parent = node.parent;

        // Replace the parent reference.
        replaceChildInParent(node.parent, node, memberAccess);

        console.log('[APPLIED] NowDeprecationUpgrader: replaced now with block.timestamp');
    }
}
