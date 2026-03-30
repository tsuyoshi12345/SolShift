/**
 * Exponentiation associativity change upgrader.
 * 
 * Change in Solidity 0.8.0:
 * - before 0.8.0, a**b**c was parsed as (a**b)**c (left-associative)
 * - from 0.8.0 onward, a**b**c is parsed as a**(b**c) (right-associative)
 * 
 * To preserve the semantics of older code, this upgrader converts
 * x**y**z into (x**y)**z.
 */

import {
    ASTNode,
    BinaryOperation,
    SourceUnit,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Check whether the operator is exponentiation.
 */
export function isExponentiationOperator(operator: string): boolean {
    return operator === '**';
}

/**
 * Check whether the node is an exponentiation operation (**).
 */
export function isExponentiationOperation(node: ASTNode): node is BinaryOperation {
    return node instanceof BinaryOperation && isExponentiationOperator(node.operator);
}

/**
 * Detect chained exponentiation.
 * Finds the x**y**z pattern.
 * 
 * @param node BinaryOperation node
 * @returns Information about chained exponentiation, or null
 */
export interface ChainedExponentiation {
    /** Outermost exponentiation node */
    outerNode: BinaryOperation;
    /** Inner exponentiation node (right-hand side) */
    innerNode: BinaryOperation;
    /** Left-hand expression (x) */
    leftmost: ASTNode;
    /** Middle expression (y) - left-hand side of the inner node */
    middle: ASTNode;
    /** Right-hand expression (z) - right-hand side of the inner node */
    rightmost: ASTNode;
}

/**
 * Detect chained exponentiation.
 * Finds the a ** b ** c form where the right-hand side is another exponentiation.
 */
export function detectChainedExponentiation(node: BinaryOperation): ChainedExponentiation | null {
    // Skip if the node is not exponentiation.
    if (!isExponentiationOperator(node.operator)) {
        return null;
    }
    
    // Check whether the right-hand side is exponentiation.
    const rightExpr = node.vRightExpression;
    if (!isExponentiationOperation(rightExpr)) {
        return null;
    }
    
    return {
        outerNode: node,
        innerNode: rightExpr,
        leftmost: node.vLeftExpression,
        middle: rightExpr.vLeftExpression,
        rightmost: rightExpr.vRightExpression,
    };
}

/**
 * Find all chained exponentiation expressions.
 */
export function findAllChainedExponentiations(sourceUnit: SourceUnit): ChainedExponentiation[] {
    const results: ChainedExponentiation[] = [];
    
    // Walk all nodes.
    const walkNodes = (node: ASTNode) => {
        if (node instanceof BinaryOperation) {
            const chained = detectChainedExponentiation(node);
            if (chained) {
                results.push(chained);
                // The inner node is already handled, so walk only the left-hand side.
                walkNodes(node.vLeftExpression);
                // Also check the rightmost branch for cases such as a**b**c**d.
                walkNodes(chained.rightmost);
                return;
            }
        }
        
        // Walk child nodes.
        for (const child of node.children) {
            walkNodes(child);
        }
    };
    
    walkNodes(sourceUnit);
    return results;
}

/**
 * Exponentiation associativity change upgrader.
 * 
 * Converts x**y**z into (x**y)**z to preserve pre-0.8.0 semantics.
 */
export class ExponentiationAssociativityUpgrader extends BaseASTUpgrader<SourceUnit> {
    /** Track SourceUnit nodes that have already been processed. */
    private processedUnits = new Set<number>();
    
    get name(): string {
        return 'ExponentiationAssociativityUpgrader';
    }

    get description(): string {
        return 'Handle the exponentiation associativity change (x**y**z → (x**y)**z)';
    }

    get sourceVersion(): string {
        return '0.7';
    }

    get targetVersion(): string {
        return '0.8';
    }

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Convert chained exponentiation into the (left)**right form.
     */
    process(node: SourceUnit): SourceUnit {
        // Skip if this SourceUnit has already been processed.
        if (this.processedUnits.has(node.id)) {
            return node;
        }
        this.processedUnits.add(node.id);
        
        // Detect chained exponentiation.
        const chainedOps = findAllChainedExponentiations(node);
        
        if (chainedOps.length === 0) {
            return node;
        }
        
        console.log(`[ExponentiationAssociativity] Found ${chainedOps.length} chained exponentiation(s)`);
        
        // Process each chained exponentiation.
        for (const chained of chainedOps) {
            this.processChainedExponentiation(chained);
        }
        
        return node;
    }
    
    /**
     * Transform chained exponentiation.
     * x ** y ** z → (x ** y) ** z
     */
    private processChainedExponentiation(chained: ChainedExponentiation): void {
        const { outerNode, innerNode, leftmost, middle, rightmost } = chained;
        
        // AST-based transformation:
        // 1. Change the outer node right-hand side to the inner node right-hand side (z)
        // 2. Change the outer node left-hand side to a new BinaryOperation (x ** y)
        
        // However, direct AST rewriting is complex in solc-typed-ast,
        // so this implementation records source-level transformation information instead.
        
        // Record source-location information when available.
        if (outerNode.src) {
            console.log(`   Converting exponentiation at src: ${outerNode.src}`);
            console.log(`   Pattern: x ** y ** z → (x ** y) ** z`);
        }
        
        // Save node information for later transformation.
        // The actual rewrite is performed at the source-code level.
        this.recordTransformation(outerNode, innerNode);
    }
    
    /**
     * Record transformation information.
     */
    private recordTransformation(outerNode: BinaryOperation, innerNode: BinaryOperation): void {
        // Mark outerNode with transformation information.
        // This is used later during source-code generation.
        
        // Describe the intended AST rewrite:
        // Change the outer node structure from:
        // Before: outerNode { left: x, right: innerNode { left: y, right: z } }
        // After:  outerNode { left: newNode { left: x, right: y }, right: z }
        
        try {
            // Read the left, middle, and right expressions.
            const x = outerNode.vLeftExpression;
            const y = innerNode.vLeftExpression;
            const z = innerNode.vRightExpression;
            
            // Note: direct AST reconstruction is complex in solc-typed-ast.
            // Record the information needed for the later rewrite instead.
            
            // Add a custom property to store transformation information.
            (outerNode as any)._exponentiationTransform = {
                type: 'left-associative',
                originalSrc: outerNode.src,
                leftExpression: x,
                middleExpression: y,
                rightExpression: z,
            };
            
            console.log(`   Marked for transformation: ${this.getExpressionString(x)} ** ${this.getExpressionString(y)} ** ${this.getExpressionString(z)}`);
        } catch (error) {
            console.warn(`   Warning: Could not record transformation details`);
        }
    }
    
    /**
     * Get a string representation of an expression for debugging.
     */
    private getExpressionString(node: ASTNode): string {
        if ('name' in node && typeof (node as any).name === 'string') {
            return (node as any).name;
        }
        if ('value' in node && (node as any).value !== undefined) {
            return String((node as any).value);
        }
        return node.type;
    }
}

/**
 * Helper that performs the transformation at the source-code level.
 * 
 * @param source Original source code
 * @param chainedOps List of detected chained exponentiation expressions
 * @returns Transformed source code
 */
export function transformExponentiationInSource(
    source: string,
    chainedOps: ChainedExponentiation[]
): string {
    if (chainedOps.length === 0) {
        return source;
    }
    
    // Sort by source location in descending order so replacements are applied from the end.
    const sortedOps = [...chainedOps].sort((a, b) => {
        const srcA = a.outerNode.src?.split(':')[0] || '0';
        const srcB = b.outerNode.src?.split(':')[0] || '0';
        return parseInt(srcB) - parseInt(srcA);
    });
    
    let result = source;
    
    for (const chained of sortedOps) {
        const outerSrc = chained.outerNode.src;
        const innerSrc = chained.innerNode.src;
        
        if (!outerSrc || !innerSrc) {
            continue;
        }
        
        // Parse source locations.
        const [outerOffset, outerLength] = outerSrc.split(':').map(Number);
        const [innerOffset, innerLength] = innerSrc.split(':').map(Number);
        
        // Identify the left-hand segment (x ** y).
        const leftPartEnd = innerOffset;
        const leftPartStart = outerOffset;
        
        // Read the original expression.
        const originalExpr = result.substring(outerOffset, outerOffset + outerLength);
        
        // Read the left-hand segment (x ** y).
        // innerOffset is the start of the right-hand side, so everything before it is the left-hand side.
        const leftPart = result.substring(leftPartStart, leftPartEnd).trim();
        
        // Read the right-hand segment.
        const rightPart = result.substring(innerOffset, innerOffset + innerLength);
        
        // Transformation: wrap the left-hand side in parentheses.
        // x ** y ** z → (x ** y) ** z
        // This requires removing the last ** from the left-hand segment.
        
        // Safer approach: use a regular expression to match the pattern.
        const exponentiationPattern = /^(.+?)\s*\*\*\s*(.+?)\s*\*\*\s*(.+)$/;
        const match = originalExpr.match(exponentiationPattern);
        
        if (match) {
            const [, x, y, z] = match;
            const transformed = `(${x.trim()} ** ${y.trim()}) ** ${z.trim()}`;
            result = result.substring(0, outerOffset) + transformed + result.substring(outerOffset + outerLength);
            console.log(`   Transformed: "${originalExpr}" → "${transformed}"`);
        }
    }
    
    return result;
}
