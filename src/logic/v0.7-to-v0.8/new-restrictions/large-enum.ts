/**
 * large-enum.ts
 * 
 * Solidity 0.8 New Restriction: enums can no longer contain 256 or more members
 * 
 * Breaking Change (0.8.0):
 * - enum definitions may contain at most 256 members
 * - this makes it safe to assume the ABI base type is always uint8
 * 
 * Conversion algorithm (desugaring):
 * 1. Phase A: expand the enum definition into a list of uint16 constants
 *    - enum MyBigEnum { A, B, C, ... } → uint16 constant MyBigEnum_A = 0; ...
 * 2. Phase B: replace type references
 *    - MyBigEnum → uint16
 * 3. Phase C: replace member accesses
 *    - MyBigEnum.SomeValue → MyBigEnum_SomeValue
 * 
 * Examples:
 * - enum BigEnum { A, B, ..., Z257 } → uint16 constant BigEnum_A = 0; ...
 * - BigEnum state → uint16 state
 * - BigEnum.A → BigEnum_A
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    EnumDefinition,
    VariableDeclaration,
    MemberAccess,
    UserDefinedTypeName,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Information about a large enum.
 */
interface LargeEnumInfo {
    enumDef: EnumDefinition;
    enumName: string;
    members: string[];
    offset: number;
    length: number;
}

/**
 * Information about a type reference.
 */
interface TypeRefInfo {
    node: ASTNode;
    offset: number;
    length: number;
}

/**
 * Information about a member access.
 */
interface MemberAccessInfo {
    node: MemberAccess;
    enumName: string;
    memberName: string;
    offset: number;
    length: number;
}

/**
 * Upgrader that expands enums with more than 256 members into uint16 constants.
 */
export class LargeEnumUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'largeEnum';
    readonly description = 'Convert enums with >256 members to uint16 constants in 0.8';

    private readonly MAX_ENUM_MEMBERS = 256;

    /**
     * Process SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || 
               node.constructor.name === 'SourceUnit' ||
               (node as any).type === 'SourceUnit';
    }

    /**
     * Get the node type.
     */
    private getNodeType(node: ASTNode): string {
        return (node as any).type || node.constructor.name;
    }

    /**
     * Collect large enum definitions.
     */
    private collectLargeEnums(sourceUnit: SourceUnit): LargeEnumInfo[] {
        const largeEnums: LargeEnumInfo[] = [];

        for (const enumDef of sourceUnit.getChildrenByType(EnumDefinition, true)) {
            const members = Array.from(enumDef.vMembers);
            
            if (members.length > this.MAX_ENUM_MEMBERS) {
                if (!enumDef.src) continue;
                
                const [offset, length] = enumDef.src.split(':').map(Number);
                const memberNames = members.map(m => m.name);

                largeEnums.push({
                    enumDef,
                    enumName: enumDef.name,
                    members: memberNames,
                    offset,
                    length
                });
            }
        }

        return largeEnums;
    }

    /**
     * Collect type references.
     */
    private collectTypeReferences(
        sourceUnit: SourceUnit,
        enumNames: Set<string>,
        sourceCode: string
    ): TypeRefInfo[] {
        const typeRefs: TypeRefInfo[] = [];

        // Look for UserDefinedTypeName nodes.
        for (const typeName of sourceUnit.getChildrenByType(UserDefinedTypeName, true)) {
            const name = (typeName as any).name || 
                        ((typeName as any).pathNode?.name) ||
                        ((typeName as any).namePath);
            
            if (name && enumNames.has(name)) {
                if (typeName.src) {
                    const [offset, length] = typeName.src.split(':').map(Number);
                    typeRefs.push({ node: typeName, offset, length });
                }
            }
        }

        // Check VariableDeclaration types.
        for (const varDecl of sourceUnit.getChildrenByType(VariableDeclaration, true)) {
            const typeName = varDecl.vType;
            if (!typeName) continue;
            
            const typeNodeType = this.getNodeType(typeName);
            if (typeNodeType === 'UserDefinedTypeName') {
                const name = (typeName as any).name || 
                            ((typeName as any).pathNode?.name) ||
                            ((typeName as any).namePath);
                
                if (name && enumNames.has(name)) {
                    if (typeName.src) {
                        const [offset, length] = typeName.src.split(':').map(Number);
                        // Check for duplicates.
                        if (!typeRefs.some(r => r.offset === offset)) {
                            typeRefs.push({ node: typeName, offset, length });
                        }
                    }
                }
            }
        }

        return typeRefs;
    }

    /**
     * Collect member accesses.
     */
    private collectMemberAccesses(
        sourceUnit: SourceUnit,
        enumNames: Set<string>,
        sourceCode: string
    ): MemberAccessInfo[] {
        const memberAccesses: MemberAccessInfo[] = [];

        for (const memberAccess of sourceUnit.getChildrenByType(MemberAccess, true)) {
            const expr = memberAccess.vExpression;
            const exprType = this.getNodeType(expr);
            
            // Case where an Identifier refers to the enum name.
            if (exprType === 'Identifier') {
                const identName = (expr as any).name;
                if (identName && enumNames.has(identName)) {
                    if (memberAccess.src) {
                        const [offset, length] = memberAccess.src.split(':').map(Number);
                        memberAccesses.push({
                            node: memberAccess,
                            enumName: identName,
                            memberName: memberAccess.memberName,
                            offset,
                            length
                        });
                    }
                }
            }
        }

        return memberAccesses;
    }

    /**
     * Generate code for constant definitions.
     */
    private generateConstantDefinitions(enumInfo: LargeEnumInfo): string {
        const lines: string[] = [];
        
        for (let i = 0; i < enumInfo.members.length; i++) {
            const memberName = enumInfo.members[i];
            const constName = `${enumInfo.enumName}_${memberName}`;
            lines.push(`uint16 constant ${constName} = ${i};`);
        }

        return lines.join('\n');
    }

    /**
     * Perform the source-code transformation.
     */
    private transformInSource(
        sourceUnit: SourceUnit,
        largeEnums: LargeEnumInfo[],
        typeRefs: TypeRefInfo[],
        memberAccesses: MemberAccessInfo[]
    ): void {
        if (largeEnums.length === 0) return;

        const originalSourceCode = sourceUnit.sourceEntryKey;

        // Collect all replacements.
        interface Replacement {
            offset: number;
            length: number;
            newCode: string;
            priority: number;  // Process higher values first (enum definition > member access > type reference)
        }
        const replacements: Replacement[] = [];

        // Phase A: replace enum definitions.
        for (const enumInfo of largeEnums) {
            const constDefs = this.generateConstantDefinitions(enumInfo);
            replacements.push({
                offset: enumInfo.offset,
                length: enumInfo.length,
                newCode: constDefs,
                priority: 3
            });
        }

        // Phase B: replace type references.
        for (const typeRef of typeRefs) {
            replacements.push({
                offset: typeRef.offset,
                length: typeRef.length,
                newCode: 'uint16',
                priority: 1
            });
        }

        // Phase C: replace member accesses.
        for (const memberAccess of memberAccesses) {
            const newName = `${memberAccess.enumName}_${memberAccess.memberName}`;
            replacements.push({
                offset: memberAccess.offset,
                length: memberAccess.length,
                newCode: newName,
                priority: 2
            });
        }

        // Sort in descending order so replacements from the end do not shift later offsets.
        replacements.sort((a, b) => {
            if (b.offset !== a.offset) return b.offset - a.offset;
            return b.priority - a.priority;  // For the same offset, use priority order.
        });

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

        // Collect large enums.
        const largeEnums = this.collectLargeEnums(node);

        if (largeEnums.length === 0) {
            console.log('[LargeEnum] No enums with >256 members found');
            return;
        }

        console.log(`[LargeEnum] Found ${largeEnums.length} large enum(s)`);

        // Build the set of enum names.
        const enumNames = new Set(largeEnums.map(e => e.enumName));

        // Collect type references and member accesses.
        const typeRefs = this.collectTypeReferences(node, enumNames, sourceCode);
        const memberAccesses = this.collectMemberAccesses(node, enumNames, sourceCode);

        console.log(`[LargeEnum] Found ${typeRefs.length} type reference(s), ${memberAccesses.length} member access(es)`);

        // Apply the source-code transformation.
        this.transformInSource(node, largeEnums, typeRefs, memberAccesses);

        console.log('[LargeEnum] Large enums converted to uint16 constants successfully');
    }
}
