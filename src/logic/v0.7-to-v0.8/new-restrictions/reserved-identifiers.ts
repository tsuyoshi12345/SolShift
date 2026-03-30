/**
 * Reserved Identifiers Upgrader
 *
 * In Solidity 0.8, declarations named this, super, and _ are prohibited.
 * Exception: public/external functions and event names are allowed for interfaces to contracts implemented in other languages.
 *
 * Conversion examples:
 *   uint this;           → uint this_var;
 *   function super() internal { }  → function super_val() internal { }
 *   uint _;              → uint _var;
 *
 * Algorithm:
 *   1. Detect declaration nodes that use prohibited names
 *   2. Exclude exceptions (public/external functions and event names)
 *   3. Rename the declaration nodes (Step A)
 *   4. Rename every Identifier that refers to those declarations (Step B)
 */

import {
    SourceUnit,
    VariableDeclaration,
    FunctionDefinition,
    ModifierDefinition,
    Identifier,
    ASTNode,
    ASTContext
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/** Reserved identifier names. */
const RESERVED_NAMES = new Set(['this', 'super', '_']);

/** Mapping from old names to new names. */
const NAME_MAPPING: Record<string, string> = {
    'this': 'this_var',
    'super': 'super_val',
    '_': '_var'
};

/** Declaration information. */
interface DeclarationInfo {
    id: number;
    name: string;
    newName: string;
    offset: number;
    length: number;
}

/** Reference information. */
interface ReferenceInfo {
    referencedDeclarationId: number;
    offset: number;
    length: number;
}

export class ReservedIdentifiersUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'reservedIdentifiers';
    readonly description = 'Rename declarations using reserved names (this, super, _)';

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node.type === 'SourceUnit';
    }

    /**
     * Parse source-location information.
     */
    private parseSourceLocation(src: string): { offset: number; length: number } {
        const [offset, length] = src.split(':').map(Number);
        return { offset, length };
    }

    /**
     * Check whether a declaration node falls under an exception.
     * - public/external FunctionDefinition nodes are allowed
     * - EventDefinition names are allowed, although parameters are still subject to renaming
     */
    private isExempt(node: ASTNode): boolean {
        if (node.type === 'FunctionDefinition') {
            const funcDef = node as FunctionDefinition;
            // Public or external functions are allowed.
            return funcDef.visibility === 'public' || funcDef.visibility === 'external';
        }
        // EventDefinition itself is allowed, so its name does not need to be changed.
        // However, this function is called on declaration nodes such as VariableDeclaration,
        // so the EventDefinition name itself is not a target here.
        return false;
    }

    /**
     * Collect declarations that use prohibited names.
     */
    private collectReservedDeclarations(sourceUnit: SourceUnit, sourceCode: string): DeclarationInfo[] {
        const declarations: DeclarationInfo[] = [];

        // Search VariableDeclaration nodes.
        const varDecls = sourceUnit.getChildrenByType(VariableDeclaration);
        for (const varDecl of varDecls) {
            if (RESERVED_NAMES.has(varDecl.name)) {
                const { offset, length } = this.parseSourceLocation(varDecl.src);
                // Find the variable name position rather than the whole declaration.
                const declText = sourceCode.slice(offset, offset + length);
                const nameIndex = declText.lastIndexOf(varDecl.name);
                if (nameIndex !== -1) {
                    declarations.push({
                        id: varDecl.id,
                        name: varDecl.name,
                        newName: NAME_MAPPING[varDecl.name],
                        offset: offset + nameIndex,
                        length: varDecl.name.length
                    });
                }
            }
        }

        // Search FunctionDefinition nodes that are not exempt.
        const funcDefs = sourceUnit.getChildrenByType(FunctionDefinition);
        for (const funcDef of funcDefs) {
            if (RESERVED_NAMES.has(funcDef.name) && !this.isExempt(funcDef)) {
                const { offset, length } = this.parseSourceLocation(funcDef.src);
                const declText = sourceCode.slice(offset, offset + length);
            // Find the name position using the "function <name>" pattern.
                const funcKeyword = 'function ';
                const funcIndex = declText.indexOf(funcKeyword);
                if (funcIndex !== -1) {
                    const nameStart = funcIndex + funcKeyword.length;
                    declarations.push({
                        id: funcDef.id,
                        name: funcDef.name,
                        newName: NAME_MAPPING[funcDef.name],
                        offset: offset + nameStart,
                        length: funcDef.name.length
                    });
                }
            }
        }

        // Search ModifierDefinition nodes.
        const modDefs = sourceUnit.getChildrenByType(ModifierDefinition);
        for (const modDef of modDefs) {
            if (RESERVED_NAMES.has(modDef.name)) {
                const { offset, length } = this.parseSourceLocation(modDef.src);
                const declText = sourceCode.slice(offset, offset + length);
            // Find the name position using the "modifier <name>" pattern.
                const modKeyword = 'modifier ';
                const modIndex = declText.indexOf(modKeyword);
                if (modIndex !== -1) {
                    const nameStart = modIndex + modKeyword.length;
                    declarations.push({
                        id: modDef.id,
                        name: modDef.name,
                        newName: NAME_MAPPING[modDef.name],
                        offset: offset + nameStart,
                        length: modDef.name.length
                    });
                }
            }
        }

        return declarations;
    }

    /**
     * Collect Identifier nodes that refer to the declarations.
     */
    private collectReferences(
        sourceUnit: SourceUnit,
        targetIds: Set<number>,
        declarationMap: Map<number, string>
    ): ReferenceInfo[] {
        const references: ReferenceInfo[] = [];

        const identifiers = sourceUnit.getChildrenByType(Identifier);
        for (const ident of identifiers) {
            // Check whether referencedDeclaration matches one of the target IDs.
            const refDeclId = ident.referencedDeclaration;
            if (refDeclId !== undefined && targetIds.has(refDeclId)) {
                const { offset, length } = this.parseSourceLocation(ident.src);
                references.push({
                    referencedDeclarationId: refDeclId,
                    offset,
                    length
                });
            }
        }

        return references;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformInSource(
        sourceUnit: SourceUnit,
        declarations: DeclarationInfo[],
        references: ReferenceInfo[],
        declarationMap: Map<number, string>
    ): void {
        const originalSourceCode = sourceUnit.sourceEntryKey;

        // Collect all replacements.
        interface Replacement {
            offset: number;
            length: number;
            newCode: string;
        }

        const replacements: Replacement[] = [];

        // Step A: replace declaration names.
        for (const decl of declarations) {
            replacements.push({
                offset: decl.offset,
                length: decl.length,
                newCode: decl.newName
            });
        }

        // Step B: replace referenced names.
        for (const ref of references) {
            const newName = declarationMap.get(ref.referencedDeclarationId);
            if (newName) {
                replacements.push({
                    offset: ref.offset,
                    length: ref.length,
                    newCode: newName
                });
            }
        }

        // Sort in descending order so replacements from the end do not shift later offsets.
        replacements.sort((a, b) => b.offset - a.offset);

        // Remove duplicates so only one replacement is kept per offset.
        const seen = new Set<number>();
        const uniqueReplacements = replacements.filter(r => {
            if (seen.has(r.offset)) return false;
            seen.add(r.offset);
            return true;
        });

        // Apply replacements.
        let sourceCode = originalSourceCode;
        for (const { offset, length, newCode } of uniqueReplacements) {
            sourceCode =
                sourceCode.slice(0, offset) +
                newCode +
                sourceCode.slice(offset + length);
        }

        sourceUnit.sourceEntryKey = sourceCode;
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        const sourceCode = node.sourceEntryKey;

        // Collect declarations that use prohibited names.
        const declarations = this.collectReservedDeclarations(node, sourceCode);

        if (declarations.length === 0) {
            console.log('[ReservedIdentifiers] No reserved identifier declarations found');
            return;
        }

        console.log(`[ReservedIdentifiers] Found ${declarations.length} reserved identifier declaration(s)`);

        // Build the mapping from declaration IDs to new names.
        const declarationMap = new Map<number, string>();
        const targetIds = new Set<number>();
        for (const decl of declarations) {
            declarationMap.set(decl.id, decl.newName);
            targetIds.add(decl.id);
        }

        // Collect references.
        const references = this.collectReferences(node, targetIds, declarationMap);

        console.log(`[ReservedIdentifiers] Found ${references.length} reference(s) to rename`);

        // Apply the source-code transformation.
        this.transformInSource(node, declarations, references, declarationMap);

        console.log(`[APPLIED] ReservedIdentifiersUpgrader: Renamed reserved identifiers (${declarations.length})`);
    }
}
