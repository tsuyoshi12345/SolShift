/**
 * Constant-precision evaluation change upgrader.
 * 
 * Change in Solidity 0.8.0:
 * - before 0.8.0, when constants were used in array lengths and similar contexts, the full evaluation tree preserved arbitrary precision
 * - from 0.8.0 onward, constant variables used as intermediate expressions are rounded just like at runtime
 * 
 * Example:
 * ```solidity
 * uint constant A = 1;
 * uint constant B = A / 2;  // pre-0.8: preserved as 0.5, 0.8+: 0
 * uint[B + B] arr;          // pre-0.8: 1, 0.8+: 0 (error)
 * ```
 * 
 * Conversion algorithm:
 * 1. Find the constant variable VAR used in the expression
 * 2. Look up its defining VariableDeclaration and read the initializer expression on the right-hand side
 * 3. If the initializer contains another constant, resolve it recursively
 * 4. Replace VAR in the original expression with the resolved literal value
 * 
 * This avoids compiler rounding and preserves pre-0.8 semantics.
 */

import {
    ASTNode,
    Identifier,
    Literal,
    BinaryOperation,
    UnaryOperation,
    SourceUnit,
    VariableDeclaration,
    ArrayTypeName,
    Expression,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Get the node type name.
 */
function getNodeType(node: any): string {
    if (!node) return '';
    // solc-typed-ast nodes expose their type through constructor.name.
    return node.constructor?.name || node.nodeType || '';
}

/**
 * Check whether a variable is constant.
 */
export function isConstantVariable(decl: VariableDeclaration): boolean {
    return decl.constant === true;
}

/**
 * Check whether a node is a reference to a constant variable.
 */
export function isConstantReference(node: ASTNode): node is Identifier {
    const nodeType = getNodeType(node);
    if (nodeType !== 'Identifier' && !(node instanceof Identifier)) {
        return false;
    }
    
    const identifier = node as Identifier;
    const refDecl = identifier.vReferencedDeclaration;
    
    const refDeclType = getNodeType(refDecl);
    if (refDeclType === 'VariableDeclaration' || refDecl instanceof VariableDeclaration) {
        return isConstantVariable(refDecl as VariableDeclaration);
    }
    
    return false;
}

/**
 * Check whether an expression is composed only of literals.
 */
export function isLiteralOnlyExpression(node: ASTNode): boolean {
    const nodeType = getNodeType(node);
    
    if (nodeType === 'Literal' || node instanceof Literal) {
        return true;
    }
    
    if (nodeType === 'BinaryOperation' || node instanceof BinaryOperation) {
        const binOp = node as BinaryOperation;
        return isLiteralOnlyExpression(binOp.vLeftExpression) && 
               isLiteralOnlyExpression(binOp.vRightExpression);
    }
    
    if (nodeType === 'UnaryOperation' || node instanceof UnaryOperation) {
        const unaryOp = node as UnaryOperation;
        return isLiteralOnlyExpression(unaryOp.vSubExpression);
    }
    
    return false;
}

/**
 * Check whether this is an array-length expression.
 */
export function isArrayLengthExpression(node: ASTNode, parent?: ASTNode): boolean {
    const parentType = getNodeType(parent);
    // Case where the node is used as a child of ArrayTypeName.
    if (parentType === 'ArrayTypeName' || parent instanceof ArrayTypeName) {
        return true;
    }
    
    return false;
}

/**
 * Information about a constant-variable reference.
 */
export interface ConstantReferenceInfo {
    /** Reference node (Identifier) */
    node: Identifier;
    /** Referenced variable declaration */
    declaration: VariableDeclaration;
    /** Variable name */
    name: string;
    /** Initializer expression */
    initializer?: Expression;
    /** Source location */
    src?: string;
    /** Whether this appears inside an array-length expression */
    inArrayLength: boolean;
}

/**
 * Information about a resolved constant value.
 */
export interface ResolvedConstant {
    /** Original variable name */
    name: string;
    /** Resolved value as a string */
    resolvedValue: string;
    /** Expression used during resolution */
    expression: string;
    /** List of dependent constants */
    dependencies: string[];
}

/**
 * Resolve a constant variable recursively and return a literal expression.
 */
export function resolveConstantValue(
    decl: VariableDeclaration,
    visited: Set<number> = new Set()
): string | null {
    // Prevent circular references.
    if (visited.has(decl.id)) {
        return null;
    }
    visited.add(decl.id);
    
    const init = decl.vValue;
    if (!init) {
        return null;
    }
    
    return resolveExpression(init, visited);
}

/**
 * Resolve an expression recursively and return a literal value.
 */
export function resolveExpression(
    node: Expression,
    visited: Set<number> = new Set()
): string | null {
    // Return literals as-is.
    if (node instanceof Literal) {
        return node.value || '0';
    }
    
    // Resolve constant references recursively.
    if (node instanceof Identifier) {
        const refDecl = node.vReferencedDeclaration;
        if (refDecl instanceof VariableDeclaration && isConstantVariable(refDecl)) {
            return resolveConstantValue(refDecl, visited);
        }
        // Non-constant references cannot be resolved.
        return null;
    }
    
    // Binary operation case.
    if (node instanceof BinaryOperation) {
        const left = resolveExpression(node.vLeftExpression, visited);
        const right = resolveExpression(node.vRightExpression, visited);
        
        if (left !== null && right !== null) {
            return `(${left} ${node.operator} ${right})`;
        }
        return null;
    }
    
    // Unary operation case.
    if (node instanceof UnaryOperation) {
        const sub = resolveExpression(node.vSubExpression, visited);
        if (sub !== null) {
            if (node.prefix) {
                return `(${node.operator}${sub})`;
            } else {
                return `(${sub}${node.operator})`;
            }
        }
        return null;
    }
    
    return null;
}

/**
 * Evaluate an expression numerically when possible.
 */
export function evaluateConstantExpression(expr: string): number | null {
    try {
        if (!expr || expr.trim() === '') {
            return null;
        }
        
        // Safe evaluation of basic arithmetic only.
        // Allowed characters: digits, operators, parentheses, spaces, and minus signs.
        const sanitized = expr.replace(/[^0-9+\-*/%() ]/g, '');
        
        // Compare the sanitized expression with the original after removing spaces.
        const exprNoSpace = expr.replace(/ /g, '');
        const sanitizedNoSpace = sanitized.replace(/ /g, '');
        
        if (sanitizedNoSpace !== exprNoSpace) {
            return null; // Contains invalid characters.
        }
        
        // Check for empty parentheses.
        if (sanitized.includes('()')) {
            return null;
        }
        
        // Use JavaScript eval here; production code should use BigInt or a dedicated parser.
        const result = Function(`"use strict"; return (${sanitized})`)();
        if (typeof result === 'number' && isFinite(result)) {
            return result;
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Find all constant-variable references in a SourceUnit.
 */
export function findAllConstantReferences(sourceUnit: SourceUnit): ConstantReferenceInfo[] {
    const results: ConstantReferenceInfo[] = [];
    
    const walkNodes = (node: ASTNode, parent?: ASTNode) => {
        if (isConstantReference(node)) {
            const refDecl = node.vReferencedDeclaration as VariableDeclaration;
            
            results.push({
                node,
                declaration: refDecl,
                name: node.name,
                initializer: refDecl.vValue,
                src: node.src,
                inArrayLength: isArrayLengthExpression(node, parent),
            });
        }
        
        for (const child of node.children) {
            walkNodes(child, node);
        }
    };
    
    walkNodes(sourceUnit);
    return results;
}

/**
 * Find constant references inside array-length expressions.
 */
export function findConstantReferencesInArrayLength(sourceUnit: SourceUnit): ConstantReferenceInfo[] {
    const results: ConstantReferenceInfo[] = [];
    
    const walkNodes = (node: ASTNode, inArrayLength: boolean = false) => {
        // Set the flag when entering the length expression of an ArrayTypeName.
        if (node instanceof ArrayTypeName && node.vLength) {
            walkNodes(node.vLength, true);
            // Also walk the base type.
            walkNodes(node.vBaseType, false);
            return;
        }
        
        if (inArrayLength && isConstantReference(node)) {
            const refDecl = node.vReferencedDeclaration as VariableDeclaration;
            
            results.push({
                node,
                declaration: refDecl,
                name: node.name,
                initializer: refDecl.vValue,
                src: node.src,
                inArrayLength: true,
            });
        }
        
        for (const child of node.children) {
            walkNodes(child, inArrayLength);
        }
    };
    
    walkNodes(sourceUnit);
    return results;
}

/**
 * Analysis result.
 */
export interface ConstantPrecisionAnalysis {
    /** Number of constant references in array-length expressions */
    arrayLengthConstantCount: number;
    /** Total number of constant references */
    totalConstantCount: number;
    /** Details of references inside array-length expressions */
    arrayLengthReferences: ConstantReferenceInfo[];
    /** Resolved constants */
    resolvedConstants: Map<string, ResolvedConstant>;
}

/**
 * Analyze a SourceUnit.
 */
export function analyzeConstantPrecision(sourceUnit: SourceUnit): ConstantPrecisionAnalysis {
    const allRefs = findAllConstantReferences(sourceUnit);
    const arrayLengthRefs = findConstantReferencesInArrayLength(sourceUnit);
    
    // Resolve constants.
    const resolvedConstants = new Map<string, ResolvedConstant>();
    
    for (const ref of arrayLengthRefs) {
        if (!resolvedConstants.has(ref.name)) {
            const resolved = resolveConstantValue(ref.declaration);
            if (resolved) {
                resolvedConstants.set(ref.name, {
                    name: ref.name,
                    resolvedValue: resolved,
                    expression: ref.initializer?.type || 'unknown',
                    dependencies: [], // TODO: track dependencies
                });
            }
        }
    }
    
    return {
        arrayLengthConstantCount: arrayLengthRefs.length,
        totalConstantCount: allRefs.length,
        arrayLengthReferences: arrayLengthRefs,
        resolvedConstants,
    };
}

/**
 * Generate code that replaces a constant variable with a literal value.
 */
export function generateConstantInlineCode(
    varName: string,
    resolvedValue: string
): string {
    return `/* ${varName} inlined: */ ${resolvedValue}`;
}

/**
 * Constant-precision evaluation change upgrader.
 * 
 * Expands constant variables used in array-length expressions into literal values.
 */
export class ConstantPrecisionUpgrader extends BaseASTUpgrader<SourceUnit> {
    /** Track SourceUnit nodes that have already been processed. */
    private processedUnits = new Set<number>();
    
    get name(): string {
        return 'ConstantPrecisionUpgrader';
    }

    get description(): string {
        return 'Handle constant-precision evaluation changes by expanding array-length constants into literals';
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
        if (!node) return false;
        const nodeType = getNodeType(node);
        return nodeType === 'SourceUnit' || node instanceof SourceUnit;
    }

    /**
     * Perform the transformation.
     */
    process(node: SourceUnit): SourceUnit {
        // Skip if this SourceUnit has already been processed.
        if (this.processedUnits.has(node.id)) {
            return node;
        }
        this.processedUnits.add(node.id);
        
        // Analyze the SourceUnit.
        const analysis = analyzeConstantPrecision(node);
        
        if (analysis.arrayLengthConstantCount === 0) {
            return node;
        }
        
        console.log(`[ConstantPrecision] Found ${analysis.arrayLengthConstantCount} constant reference(s) in array length expressions`);
        
        // Record transformation information for each reference.
        for (const ref of analysis.arrayLengthReferences) {
            this.recordConstantInlining(ref, analysis.resolvedConstants);
        }
        
        return node;
    }
    
    /**
     * Record constant inlining information.
     */
    private recordConstantInlining(
        ref: ConstantReferenceInfo,
        resolvedConstants: Map<string, ResolvedConstant>
    ): void {
        const resolved = resolvedConstants.get(ref.name);
        
        if (resolved) {
            const inlineCode = generateConstantInlineCode(ref.name, resolved.resolvedValue);
            
            // Add a custom property to the node.
            (ref.node as any)._constantPrecisionTransform = {
                type: 'constant-inline',
                variableName: ref.name,
                originalSrc: ref.src,
                resolvedValue: resolved.resolvedValue,
                inlineCode,
            };
            
            console.log(`   ${ref.name} → ${resolved.resolvedValue}`);
        } else {
            console.log(`   ${ref.name} (could not resolve)`);
        }
    }
}

/**
 * Source-level constant inlining.
 */
export function transformConstantPrecisionInSource(
    source: string,
    references: ConstantReferenceInfo[],
    resolvedConstants: Map<string, ResolvedConstant>
): string {
    if (references.length === 0) {
        return source;
    }
    
    // Sort by source location in descending order so replacements are applied from the end.
    const sortedRefs = [...references].sort((a, b) => {
        const srcA = a.src?.split(':')[0] || '0';
        const srcB = b.src?.split(':')[0] || '0';
        return parseInt(srcB) - parseInt(srcA);
    });
    
    let result = source;
    
    for (const ref of sortedRefs) {
        if (!ref.src) continue;
        
        const resolved = resolvedConstants.get(ref.name);
        if (!resolved) continue;
        
        const [offset, length] = ref.src.split(':').map(Number);
        
        // Replace the variable name with the literal value.
        const original = result.substring(offset, offset + length);
        const replacement = resolved.resolvedValue;
        
        result = result.substring(0, offset) + replacement + result.substring(offset + length);
        console.log(`   Transformed: "${original}" → "${replacement}"`);
    }
    
    return result;
}

/**
 * Expression patterns that may be affected by the precision change.
 */
export const PRECISION_AFFECTED_PATTERNS = [
    'A / B where result is fractional',
    'A * B / C where intermediate overflow',
    'Nested constant references in array length',
];

/**
 * Problem description.
 */
export const CONSTANT_PRECISION_DESCRIPTION = `
Constant Precision Evaluation Change (Solidity 0.8.0)

Before 0.8.0:
- Constants in array length expressions were evaluated with arbitrary precision
- Intermediate values maintained full precision throughout the evaluation tree

After 0.8.0:
- Constant variables used as intermediate expressions are rounded
- Same behavior as runtime expressions

Example:
  uint constant A = 1;
  uint constant B = A / 2;  // Before: 0.5, After: 0
  uint[B + B] arr;          // Before: 1, After: 0 (error!)

Solution:
- Inline constant expressions as literals to preserve arbitrary precision
- Replace: uint[B + B] arr → uint[(1/2) + (1/2)] arr
`;
