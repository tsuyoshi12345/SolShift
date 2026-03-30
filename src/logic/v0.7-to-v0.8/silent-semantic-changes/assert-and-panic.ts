/**
 * Assert and Panic behavior change upgrader.
 * 
 * Change in Solidity 0.8.0:
 * - before 0.8.0, assert failures, division by zero, and similar cases used the invalid opcode (consuming all gas)
 * - from 0.8.0 onward, they use the revert opcode and return Panic(uint256) error data (refunding unused gas)
 * 
 * Panic codes:
 * - 0x00: generic assertion failure
 * - 0x01: assert condition evaluated to false
 * - 0x11: arithmetic overflow/underflow
 * - 0x12: division or modulo by zero (x / 0 or x % 0)
 * - 0x21: conversion to an invalid enum value
 * - 0x22: invalid access to a storage byte array
 * - 0x31: pop() called on an empty array
 * - 0x32: array out-of-bounds access
 * - 0x41: excessive memory allocation
 * - 0x51: call to a zero-initialized internal function variable
 * 
 * This upgrader preserves the old invalid-opcode semantics by:
 * 1. Rewriting assert(X) → if (!X) { assembly { invalid() } }
 * 2. Inserting if (y == 0) { assembly { invalid() } } before x / y or x % y
 * 
 * Note: arithmetic overflow already wrapped around in 0.7.x,
 * so wrapping with unchecked {} is sufficient and handled by SafeMathRemovalUpgrader.
 */

import {
    ASTNode,
    FunctionCall,
    BinaryOperation,
    Identifier,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    ExpressionStatement,
    Statement,
    Block,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Check whether the node is an assert() call.
 */
export function isAssertCall(node: ASTNode): node is FunctionCall {
    if (!(node instanceof FunctionCall)) {
        return false;
    }
    
    const expr = node.vExpression;
    if (expr instanceof Identifier && expr.name === 'assert') {
        return true;
    }
    
    return false;
}

/**
 * Check whether the node is a division (/) or modulo (%) operation.
 */
export function isDivisionOrModulo(node: ASTNode): node is BinaryOperation {
    if (!(node instanceof BinaryOperation)) {
        return false;
    }
    
    return node.operator === '/' || node.operator === '%';
}

/**
 * Check whether the node is integer division, excluding floating point.
 * Solidity has no floating-point types, so almost all division falls into this case.
 */
export function isIntegerDivision(node: BinaryOperation): boolean {
    // Solidity has no floating-point types, so all / and % operations are integer arithmetic.
    return node.operator === '/' || node.operator === '%';
}

/**
 * Check whether the denominator (right-hand side) is the literal 0.
 */
export function isDenominatorZeroLiteral(node: BinaryOperation): boolean {
    const right = node.vRightExpression;
    
    // Literal case.
    if ('value' in right && right.value === '0') {
        return true;
    }
    
    return false;
}

/**
 * Check whether the denominator is guaranteed to be a non-zero constant.
 * No check is needed for constants that are provably non-zero.
 */
export function isDenominatorNonZeroConstant(node: BinaryOperation): boolean {
    const right = node.vRightExpression;
    
    // Literal case where the value is not 0.
    if ('value' in right) {
        const value = (right as any).value;
        if (typeof value === 'string') {
            // Numeric literal.
            const num = parseInt(value, 10);
            if (!isNaN(num) && num !== 0) {
                return true;
            }
            // Hexadecimal literal.
            if (value.startsWith('0x') || value.startsWith('0X')) {
                const hexNum = parseInt(value, 16);
                if (!isNaN(hexNum) && hexNum !== 0) {
                    return true;
                }
            }
        }
    }
    
    return false;
}

/**
 * Information about an assert call.
 */
export interface AssertCallInfo {
    /** assert() call node */
    node: FunctionCall;
    /** Condition expression */
    condition: ASTNode;
    /** Source location */
    src?: string;
}

/**
 * Information about a division/modulo operation.
 */
export interface DivisionInfo {
    /** BinaryOperation node */
    node: BinaryOperation;
    /** Operator ('/' or '%') */
    operator: string;
    /** Numerator (left-hand side) */
    numerator: ASTNode;
    /** Denominator (right-hand side) */
    denominator: ASTNode;
    /** Source location */
    src?: string;
    /** Whether the denominator is a non-zero constant */
    isNonZeroConstant: boolean;
}

/**
 * Find all assert calls in a SourceUnit.
 */
export function findAllAssertCalls(sourceUnit: SourceUnit): AssertCallInfo[] {
    const results: AssertCallInfo[] = [];
    
    const walkNodes = (node: ASTNode) => {
        if (isAssertCall(node)) {
            const args = node.vArguments;
            if (args.length > 0) {
                results.push({
                    node,
                    condition: args[0],
                    src: node.src,
                });
            }
        }
        
        for (const child of node.children) {
            walkNodes(child);
        }
    };
    
    walkNodes(sourceUnit);
    return results;
}

/**
 * Find all division/modulo operations in a SourceUnit.
 */
export function findAllDivisions(sourceUnit: SourceUnit): DivisionInfo[] {
    const results: DivisionInfo[] = [];
    
    const walkNodes = (node: ASTNode) => {
        if (isDivisionOrModulo(node)) {
            const isNonZeroConstant = isDenominatorNonZeroConstant(node);
            
            results.push({
                node,
                operator: node.operator,
                numerator: node.vLeftExpression,
                denominator: node.vRightExpression,
                src: node.src,
                isNonZeroConstant,
            });
        }
        
        for (const child of node.children) {
            walkNodes(child);
        }
    };
    
    walkNodes(sourceUnit);
    return results;
}

/**
 * Generate code that rewrites assert(X) to if (!X) { assembly { invalid() } }.
 */
export function generateAssertReplacement(condition: string): string {
    return `if (!(${condition})) { assembly { invalid() } }`;
}

/**
 * Generate code for a division-by-zero check.
 */
export function generateZeroDivisionCheck(denominator: string): string {
    return `if (${denominator} == 0) { assembly { invalid() } }`;
}

/**
 * Analysis information for the transformation result.
 */
export interface AssertPanicAnalysis {
    /** Number of assert calls */
    assertCount: number;
    /** Number of division/modulo operations */
    divisionCount: number;
    /** Number of divisions that need zero checks */
    divisionNeedingCheckCount: number;
    /** Details of assert calls */
    asserts: AssertCallInfo[];
    /** Details of divisions */
    divisions: DivisionInfo[];
}

/**
 * Analyze a SourceUnit.
 */
export function analyzeAssertAndPanic(sourceUnit: SourceUnit): AssertPanicAnalysis {
    const asserts = findAllAssertCalls(sourceUnit);
    const divisions = findAllDivisions(sourceUnit);
    
    const divisionNeedingCheck = divisions.filter(d => !d.isNonZeroConstant);
    
    return {
        assertCount: asserts.length,
        divisionCount: divisions.length,
        divisionNeedingCheckCount: divisionNeedingCheck.length,
        asserts,
        divisions,
    };
}

/**
 * Assert and Panic behavior change upgrader.
 * 
 * Transforms code to preserve 0.7.x semantics (invalid opcode and full gas consumption).
 */
export class AssertPanicUpgrader extends BaseASTUpgrader<SourceUnit> {
    /** Track SourceUnit nodes that have already been processed. */
    private processedUnits = new Set<number>();
    
    get name(): string {
        return 'AssertPanicUpgrader';
    }

    get description(): string {
        return 'Handle the assert/Panic behavior change (invalid opcode → Panic revert)';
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
     * Perform the transformation.
     */
    process(node: SourceUnit): SourceUnit {
        // Skip if this SourceUnit has already been processed.
        if (this.processedUnits.has(node.id)) {
            return node;
        }
        this.processedUnits.add(node.id);
        
        // Analyze the SourceUnit.
        const analysis = analyzeAssertAndPanic(node);
        
        if (analysis.assertCount === 0 && analysis.divisionNeedingCheckCount === 0) {
            return node;
        }
        
        console.log(`[AssertPanic] Found ${analysis.assertCount} assert call(s), ${analysis.divisionNeedingCheckCount} division(s) needing check`);
        
        // Record transformation information for assert calls.
        for (const assertInfo of analysis.asserts) {
            this.recordAssertTransformation(assertInfo);
        }
        
        // Record inserted check information for divisions.
        for (const divInfo of analysis.divisions) {
            if (!divInfo.isNonZeroConstant) {
                this.recordDivisionCheck(divInfo);
            }
        }
        
        return node;
    }
    
    /**
     * Record assert transformation information.
     */
    private recordAssertTransformation(info: AssertCallInfo): void {
        const conditionStr = this.getExpressionString(info.condition);
        const replacement = generateAssertReplacement(conditionStr);
        
        // Add a custom property to the node.
        (info.node as any)._assertPanicTransform = {
            type: 'assert-to-invalid',
            originalSrc: info.src,
            condition: conditionStr,
            replacement,
        };
        
        console.log(`   Assert: assert(${conditionStr}) → ${replacement}`);
    }
    
    /**
     * Record division-check information.
     */
    private recordDivisionCheck(info: DivisionInfo): void {
        const denominatorStr = this.getExpressionString(info.denominator);
        const check = generateZeroDivisionCheck(denominatorStr);
        
        // Add a custom property to the node.
        (info.node as any)._assertPanicTransform = {
            type: 'division-check',
            originalSrc: info.src,
            operator: info.operator,
            denominator: denominatorStr,
            checkCode: check,
        };
        
        console.log(`   Division: x ${info.operator} ${denominatorStr} → Insert: ${check}`);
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
        if (node instanceof BinaryOperation) {
            const left = this.getExpressionString(node.vLeftExpression);
            const right = this.getExpressionString(node.vRightExpression);
            return `${left} ${node.operator} ${right}`;
        }
        return node.type;
    }
}

/**
 * Source-level transformation of assert calls.
 */
export function transformAssertInSource(
    source: string,
    asserts: AssertCallInfo[]
): string {
    if (asserts.length === 0) {
        return source;
    }
    
    // Sort by source location in descending order so replacements are applied from the end.
    const sortedAsserts = [...asserts].sort((a, b) => {
        const srcA = a.src?.split(':')[0] || '0';
        const srcB = b.src?.split(':')[0] || '0';
        return parseInt(srcB) - parseInt(srcA);
    });
    
    let result = source;
    
    for (const assertInfo of sortedAsserts) {
        if (!assertInfo.src) continue;
        
        const [offset, length] = assertInfo.src.split(':').map(Number);
        
        // Detect the assert(condition); pattern.
        const original = result.substring(offset, offset + length);
        const assertPattern = /^assert\s*\(\s*(.+)\s*\)$/;
        const match = original.match(assertPattern);
        
        if (match) {
            const condition = match[1];
            const replacement = generateAssertReplacement(condition);
            result = result.substring(0, offset) + replacement + result.substring(offset + length);
            console.log(`   Transformed: "${original}" → "${replacement}"`);
        }
    }
    
    return result;
}

/**
 * Source-level insertion of division checks.
 * 
 * Note: this is a simplified implementation and does not handle complex cases.
 */
export function transformDivisionInSource(
    source: string,
    divisions: DivisionInfo[]
): string {
    if (divisions.length === 0) {
        return source;
    }
    
    // Filter to divisions that actually need checks.
    const needCheck = divisions.filter(d => !d.isNonZeroConstant);
    
    if (needCheck.length === 0) {
        return source;
    }
    
    // Sort by source location in descending order so insertions are applied from the end.
    const sortedDivisions = [...needCheck].sort((a, b) => {
        const srcA = a.src?.split(':')[0] || '0';
        const srcB = b.src?.split(':')[0] || '0';
        return parseInt(srcB) - parseInt(srcA);
    });
    
    let result = source;
    
    for (const divInfo of sortedDivisions) {
        if (!divInfo.src) continue;
        
        const [offset] = divInfo.src.split(':').map(Number);
        
        // Find the start of the line.
        let lineStart = offset;
        while (lineStart > 0 && result[lineStart - 1] !== '\n') {
            lineStart--;
        }
        
        // Get the indentation.
        const indentMatch = result.substring(lineStart, offset).match(/^(\s*)/);
        const indent = indentMatch ? indentMatch[1] : '';
        
        // Get the denominator string representation (simplified implementation).
        const denominatorStr = getDenominatorString(divInfo);
        const check = generateZeroDivisionCheck(denominatorStr);
        
        // Insert the check before the line.
        result = result.substring(0, lineStart) + indent + check + '\n' + result.substring(lineStart);
        console.log(`   Inserted: ${check}`);
    }
    
    return result;
}

/**
 * Get the string representation of the denominator.
 */
function getDenominatorString(divInfo: DivisionInfo): string {
    const denom = divInfo.denominator;
    
    if ('name' in denom && typeof (denom as any).name === 'string') {
        return (denom as any).name;
    }
    if ('value' in denom && (denom as any).value !== undefined) {
        return String((denom as any).value);
    }
    
    // Use a placeholder for complex expressions.
    return 'denominator';
}
