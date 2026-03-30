/**
 * function-call-options.ts
 * 
 * Solidity 0.8 New Restriction: chained function call options are no longer allowed
 * 
 * Breaking Change (0.8.0):
 * - c.f{gas: 10000}{value: 1}() is disallowed
 * - function call options can only be specified once
 * - it must be rewritten as c.f{gas: 10000, value: 1}()
 * 
 * AST structure:
 * - chained option specifications are represented as nested FunctionCall/FunctionCallOptions nodes
 * - Outer: the {value: 1}() portion
 * - Inner: the c.f{gas: 10000} portion
 * 
 * Conversion algorithm:
 * 1. Detect chained options (nested FunctionCallOptions)
 * 2. Merge all options
 * 3. Consolidate them into a single options block
 * 
 * Examples:
 * - c.f{gas: 10000}{value: 1}() → c.f{gas: 10000, value: 1}()
 * - addr.call{gas: 1000}{value: msg.value}("") → addr.call{gas: 1000, value: msg.value}("")
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    FunctionCall,
    FunctionCallOptions,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Option information.
 */
interface OptionInfo {
    name: string;
    value: string;
}

/**
 * Result of detecting chained options.
 */
interface ChainedOptionsInfo {
    outerNode: FunctionCallOptions | FunctionCall;
    allOptions: OptionInfo[];
    baseExpression: string;  // Original function call portion (such as c.f)
    fullSrc: { offset: number; length: number };
}

/**
 * Upgrader that merges chained function call options into a single options block.
 */
export class FunctionCallOptionsUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'functionCallOptions';
    readonly description = 'Merge chained function call options into single options block in 0.8';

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
     * Check whether the node is a FunctionCallOptions node.
     */
    private isFunctionCallOptions(node: ASTNode): node is FunctionCallOptions {
        const nodeType = this.getNodeType(node);
        return nodeType === 'FunctionCallOptions' || node instanceof FunctionCallOptions;
    }

    /**
     * Check whether the node has options.
     * This covers FunctionCallOptions and FunctionCall nodes with names/options properties.
     */
    private hasOptions(node: ASTNode): boolean {
        const nodeType = this.getNodeType(node);
        
        if (nodeType === 'FunctionCallOptions') {
            return true;
        }
        
        // FunctionCall may also have a names property in the older AST format.
        if (nodeType === 'FunctionCall') {
            const funcCall = node as FunctionCall;
            if ((funcCall as any).names && (funcCall as any).names.length > 0) {
                return true;
            }
        }
        
        return false;
    }

    /**
     * Get option information from a node.
     */
    private getOptions(node: ASTNode, sourceCode: string): OptionInfo[] {
        const options: OptionInfo[] = [];
        const nodeType = this.getNodeType(node);
        
        if (nodeType === 'FunctionCallOptions') {
            const optionsNode = node as FunctionCallOptions;
            const names = (optionsNode as any).names || [];
            const optionArgs = Array.from(optionsNode.vOptions || []);
            
            for (let i = 0; i < names.length && i < optionArgs.length; i++) {
                const optArg = optionArgs[i];
                if (optArg.src) {
                    const [offset, length] = optArg.src.split(':').map(Number);
                    const valueCode = sourceCode.slice(offset, offset + length);
                    options.push({ name: names[i], value: valueCode });
                }
            }
        }
        
        // Case where FunctionCall uses the names property (older format).
        if (nodeType === 'FunctionCall') {
            const funcCall = node as FunctionCall;
            const names = (funcCall as any).names || [];
            const args = Array.from(funcCall.vArguments || []);
            
            for (let i = 0; i < names.length && i < args.length; i++) {
                const arg = args[i];
                if (arg.src) {
                    const [offset, length] = arg.src.split(':').map(Number);
                    const valueCode = sourceCode.slice(offset, offset + length);
                    options.push({ name: names[i], value: valueCode });
                }
            }
        }
        
        return options;
    }

    /**
     * Get the inner expression.
     */
    private getInnerExpression(node: ASTNode): ASTNode | null {
        const nodeType = this.getNodeType(node);
        
        if (nodeType === 'FunctionCallOptions') {
            return (node as FunctionCallOptions).vExpression;
        }
        
        if (nodeType === 'FunctionCall') {
            return (node as FunctionCall).vExpression;
        }
        
        return null;
    }

    /**
     * Detect chained options.
     * This finds cases where the expression of a FunctionCallOptions node is another options-bearing node.
     */
    private detectChainedOptions(sourceUnit: SourceUnit, sourceCode: string): ChainedOptionsInfo[] {
        const chainedOptions: ChainedOptionsInfo[] = [];
        const processedNodes = new Set<number>();

        // Look for FunctionCallOptions.
        const allNodes: ASTNode[] = [];
        
        // Collect FunctionCallOptions.
        try {
            for (const node of sourceUnit.getChildrenByType(FunctionCallOptions, true)) {
                allNodes.push(node);
            }
        } catch (e) {
            // Ignore cases where there are no FunctionCallOptions nodes.
        }

        for (const outerNode of allNodes) {
            if (processedNodes.has(outerNode.id)) continue;
            
            const innerExpr = this.getInnerExpression(outerNode);
            if (!innerExpr) continue;
            
            // Check whether the inner expression also has options.
            if (!this.hasOptions(innerExpr)) continue;
            
            // Detected chained options.
            const allOpts: OptionInfo[] = [];
            let currentNode: ASTNode | null = outerNode;
            let baseExpr: ASTNode | null = null;
            
            // Collect options recursively.
            while (currentNode && this.hasOptions(currentNode)) {
                const opts = this.getOptions(currentNode, sourceCode);
                allOpts.unshift(...opts);  // Prepend inner options.
                processedNodes.add(currentNode.id);
                
                baseExpr = this.getInnerExpression(currentNode);
                currentNode = baseExpr;
            }
            
            if (allOpts.length > 0 && baseExpr && baseExpr.src) {
                const [baseOffset, baseLength] = baseExpr.src.split(':').map(Number);
                const baseCode = sourceCode.slice(baseOffset, baseOffset + baseLength);
                
                if (outerNode.src) {
                    const [outerOffset, outerLength] = outerNode.src.split(':').map(Number);
                    
                    chainedOptions.push({
                        outerNode: outerNode as FunctionCallOptions,
                        allOptions: allOpts,
                        baseExpression: baseCode,
                        fullSrc: { offset: outerOffset, length: outerLength }
                    });
                }
            }
        }

        return chainedOptions;
    }

    /**
     * Perform the source-code transformation.
     */
    private transformChainedOptionsInSource(
        sourceUnit: SourceUnit,
        chainedOptions: ChainedOptionsInfo[]
    ): void {
        if (chainedOptions.length === 0) return;

        const originalSourceCode = sourceUnit.sourceEntryKey;

        // Sort in descending order so replacements from the end do not shift later offsets.
        const sorted = [...chainedOptions].sort((a, b) => {
            return b.fullSrc.offset - a.fullSrc.offset;
        });

        // Collect replacement information for each transformation.
        interface Replacement {
            offset: number;
            length: number;
            newCode: string;
        }
        const replacements: Replacement[] = [];

        for (const info of sorted) {
            // Generate code with merged options.
            const optionsStr = info.allOptions
                .map(opt => `${opt.name}: ${opt.value}`)
                .join(', ');
            
            const newCode = `${info.baseExpression}{${optionsStr}}`;

            replacements.push({
                offset: info.fullSrc.offset,
                length: info.fullSrc.length,
                newCode
            });
        }

        // Apply replacements in descending order.
        let sourceCode = originalSourceCode;
        for (const { offset, length, newCode } of replacements) {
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
        
        // Detect chained options.
        const chainedOptions = this.detectChainedOptions(node, sourceCode);

        if (chainedOptions.length === 0) {
            console.log('[FunctionCallOptions] No chained function call options found');
            return;
        }

        console.log(`[FunctionCallOptions] Found ${chainedOptions.length} chained option(s)`);

        // Apply the source-code transformation.
        this.transformChainedOptionsInSource(node, chainedOptions);

        console.log('[FunctionCallOptions] Chained options merged successfully');
    }
}
