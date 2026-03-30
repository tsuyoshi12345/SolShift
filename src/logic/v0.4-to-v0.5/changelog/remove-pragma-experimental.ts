/**
 * RemovePragmaExperimentalUpgrader
 *
 * Removes pragma experimental directives that became deprecated in Solidity 0.5.0 and later.
 * Example: pragma experimental "v0.5.0"; → removed
 */
import {
    SourceUnit,
    PragmaDirective,
    ASTNode,
    ASTContext
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class RemovePragmaExperimentalUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'RemovePragmaExperimentalUpgrader';
    readonly description = 'Remove pragma experimental directives (for example, v0.5.0)';

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, _context: ASTContext): void {
        // Detect and remove pragma experimental directives.
        const toRemove: PragmaDirective[] = [];
        for (const pragma of sourceUnit.vPragmaDirectives) {
            if (pragma.vIdentifier === 'experimental') {
                // Remove all experimental pragmas, not just v0.5.0.
                toRemove.push(pragma);
            }
        }
        for (const pragma of toRemove) {
            sourceUnit.removeChild(pragma);
            // Remove it from vPragmaDirectives as well.
            const idx = sourceUnit.vPragmaDirectives.indexOf(pragma);
            if (idx !== -1 && Array.isArray((sourceUnit as any).vPragmaDirectives)) {
                (sourceUnit as any).vPragmaDirectives.splice(idx, 1);
            } else if (idx !== -1) {
                // If vPragmaDirectives is readonly, replace it with a new array.
                (sourceUnit as any).vPragmaDirectives = [
                    ...sourceUnit.vPragmaDirectives.slice(0, idx),
                    ...sourceUnit.vPragmaDirectives.slice(idx + 1)
                ];
            }
            console.log(`[APPLIED] RemovePragmaExperimentalUpgrader: Removed pragma experimental directive`);
        }
    }
}
