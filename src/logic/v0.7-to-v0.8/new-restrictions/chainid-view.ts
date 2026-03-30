/**
 * Chainid View Upgrader
 *
 * In Solidity 0.8, the chainid builtin in inline assembly
 * is considered view rather than pure.
 *
 * Conversion example:
 *   function getChainId() public pure returns (uint256) {
 *       assembly { ... chainid() ... }
 *   }
 *   ↓
 *   function getChainId() public view returns (uint256) {
 *       assembly { ... chainid() ... }
 *   }
 *
 * Detection criteria:
 *   - a FunctionDefinition node
 *   - stateMutability is "pure"
 *   - the function body contains InlineAssembly with a chainid instruction
 *
 * Transformation:
 *   - change stateMutability from "pure" to "view"
 */

import {
    SourceUnit,
    FunctionDefinition,
    InlineAssembly,
    ASTNode,
    ASTContext,
    FunctionStateMutability
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

interface ConversionTarget {
    funcDef: FunctionDefinition;
    offset: number;
    length: number;
    originalText: string;
}

export class ChainidViewUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'chainidView';
    readonly description = 'Change pure functions using chainid in inline assembly to view';

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node.type === 'SourceUnit';
    }

    /**
     * Parse source location information.
     */
    private parseSourceLocation(src: string): { offset: number; length: number } {
        const [offset, length] = src.split(':').map(Number);
        return { offset, length };
    }

    /**
     * Check whether an InlineAssembly node contains chainid.
     */
    private containsChainid(inlineAssembly: InlineAssembly): boolean {
        // Check the InlineAssembly operations or yul property.
        const operations = (inlineAssembly as any).operations;
        const yul = (inlineAssembly as any).yul;
        const externalReferences = (inlineAssembly as any).externalReferences;

        // Check the operations string.
        if (operations && typeof operations === 'string') {
            if (operations.includes('chainid')) {
                return true;
            }
        }

        // Check the yul block recursively.
        if (yul) {
            if (this.searchChainidInYul(yul)) {
                return true;
            }
        }

        // Check directly from source code.
        const src = inlineAssembly.src;
        if (src) {
            // In some cases this would require checking the source range directly.
            // This implementation relies on AST node contents instead.
        }

        return false;
    }

    /**
     * Recursively search a Yul AST node for chainid.
     */
    private searchChainidInYul(yulNode: any): boolean {
        if (!yulNode) return false;

        // Check the node type.
        const nodeType = yulNode.nodeType || yulNode.type;

        // Match YulFunctionCall nodes whose name is "chainid".
        if (nodeType === 'YulFunctionCall') {
            const funcName = yulNode.functionName?.name || yulNode.functionName;
            if (funcName === 'chainid') {
                return true;
            }
        }

        // Match YulIdentifier nodes whose name is "chainid".
        if (nodeType === 'YulIdentifier') {
            if (yulNode.name === 'chainid') {
                return true;
            }
        }

        // Recursively check child nodes.
        for (const key of Object.keys(yulNode)) {
            const value = yulNode[key];
            if (value && typeof value === 'object') {
                if (Array.isArray(value)) {
                    for (const item of value) {
                        if (item && typeof item === 'object') {
                            if (this.searchChainidInYul(item)) {
                                return true;
                            }
                        }
                    }
                } else {
                    if (this.searchChainidInYul(value)) {
                        return true;
                    }
                }
            }
        }

        return false;
    }

    /**
     * Check whether the function contains InlineAssembly that uses chainid.
     */
    private functionContainsChainid(funcDef: FunctionDefinition): boolean {
        // Collect InlineAssembly nodes from the function body.
        const inlineAssemblies = funcDef.getChildrenByType(InlineAssembly);

        for (const assembly of inlineAssemblies) {
            if (this.containsChainid(assembly)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Check whether the function is pure and uses chainid.
     */
    private isPureWithChainid(funcDef: FunctionDefinition): boolean {
        // Check whether stateMutability is pure.
        if (funcDef.stateMutability !== FunctionStateMutability.Pure) {
            return false;
        }

        // Check whether it contains chainid.
        return this.functionContainsChainid(funcDef);
    }

    /**
     * Collect target functions.
     */
    private collectPureFunctionsWithChainid(
        sourceUnit: SourceUnit,
        sourceCode: string
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const functionDefs = sourceUnit.getChildrenByType(FunctionDefinition);

        for (const funcDef of functionDefs) {
            if (!this.isPureWithChainid(funcDef)) {
                continue;
            }

            const { offset, length } = this.parseSourceLocation(funcDef.src);
            const originalText = sourceCode.slice(offset, offset + length);

            targets.push({
                funcDef,
                offset,
                length,
                originalText
            });
        }

        return targets;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformInSource(
        sourceUnit: SourceUnit,
        targets: ConversionTarget[]
    ): void {
        if (targets.length === 0) return;

        let sourceCode = sourceUnit.sourceEntryKey;

        // Sort in descending order so replacements from the end do not shift later offsets.
        targets.sort((a, b) => b.offset - a.offset);

        // Remove duplicates.
        const seen = new Set<number>();
        const uniqueTargets = targets.filter(t => {
            if (seen.has(t.offset)) return false;
            seen.add(t.offset);
            return true;
        });

        // Apply replacements.
        for (const { offset, length, originalText } of uniqueTargets) {
            // Replace "pure" with "view" inside the function definition.
            // Patterns include: public pure, internal pure, external pure, ) pure, pure returns, etc.
            // Use word boundaries so only the keyword "pure" is replaced.
            const newText = originalText.replace(
                /\bpure\b/g,
                'view'
            );

            // Replace only when a change is actually needed.
            if (newText !== originalText) {
                sourceCode =
                    sourceCode.slice(0, offset) +
                    newText +
                    sourceCode.slice(offset + length);
            }
        }

        sourceUnit.sourceEntryKey = sourceCode;
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        const sourceCode = node.sourceEntryKey;

        // Collect conversion targets.
        const targets = this.collectPureFunctionsWithChainid(node, sourceCode);

        if (targets.length === 0) {
            console.log('[ChainidView] No pure functions with chainid found');
            return;
        }

        console.log(`[ChainidView] Found ${targets.length} pure function(s) with chainid`);

        // Apply the source-code transformation.
        this.transformInSource(node, targets);

        console.log('[ChainidView] Changed pure to view successfully');
    }
}
