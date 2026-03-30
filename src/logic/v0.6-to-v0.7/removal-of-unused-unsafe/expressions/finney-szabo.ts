/**
 * FinneyAndSzaboUpgrader
 *
 * v0.6 → v0.7: removal of finney and szabo denominations
 *
 * Change summary:
 * - The finney and szabo denominations are removed
 * - They are rarely used and make the actual amount harder to read
 * - Use explicit values such as 1e15 or 1e12 instead
 *
 * Conversion rules:
 * - X finney → Xe15 (1 finney = 10^15 wei)
 * - Y szabo → Ye12 (1 szabo = 10^12 wei)
 *
 * Example:
 * ```solidity
 * // 0.6.x
 * uint256 amount = 5 finney;
 * uint256 fee = 20 szabo;
 * uint256 decimal = 1.5 finney;
 * 
 * // 0.7.x
 * uint256 amount = 5e15;
 * uint256 fee = 20e12;
 * uint256 decimal = 1.5e15;
 * ```
 *
 * Algorithm:
 * 1. Find literal nodes representing numeric literals
 * 2. Check whether subdenomination is "finney" or "szabo"
 * 3. Rewrite the value into exponential notation
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    Literal,
    LiteralKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

// =============================================================================
// Type Definitions
// =============================================================================

/**
 * Information about a finney/szabo literal.
 */
export interface DenominationInfo {
    /** Contract name. */
    contractName: string;
    /** Function name, or an empty string at top level. */
    functionName: string;
    /** Denomination kind. */
    denomination: 'finney' | 'szabo';
    /** Original coefficient value. */
    originalValue: string;
    /** Converted value. */
    convertedValue: string;
    /** Literal node. */
    node: Literal;
}

/**
 * Conversion result.
 */
export interface DenominationResult {
    /** Number of detected literals. */
    totalDetected: number;
    /** Number of converted literals. */
    totalConverted: number;
    /** Details about detected literals. */
    literals: DenominationInfo[];
}

// =============================================================================
// Constants
// =============================================================================

/**
 * Exponent for finney (10^15).
 */
export const FINNEY_EXPONENT = 15;

/**
 * Exponent for szabo (10^12).
 */
export const SZABO_EXPONENT = 12;

/**
 * Supported denominations.
 */
export const SUPPORTED_DENOMINATIONS = ['finney', 'szabo'] as const;
export type SupportedDenomination = typeof SUPPORTED_DENOMINATIONS[number];

// =============================================================================
// Utility Functions
// =============================================================================

/**
 * Check whether a denomination is supported.
 * @param denomination Denomination string.
 * @returns True for finney or szabo.
 */
export function isSupportedDenomination(denomination: string | undefined): denomination is SupportedDenomination {
    if (!denomination) return false;
    return SUPPORTED_DENOMINATIONS.includes(denomination.toLowerCase() as SupportedDenomination);
}

/**
 * Get the exponent for a denomination.
 * @param denomination Denomination, either finney or szabo.
 * @returns Exponent value: 15 for finney, 12 for szabo.
 */
export function getExponent(denomination: SupportedDenomination): number {
    return denomination === 'finney' ? FINNEY_EXPONENT : SZABO_EXPONENT;
}

/**
 * Convert a value to exponential notation.
 * @param value Original numeric string.
 * @param denomination Denomination.
 * @returns Converted string, for example "5e15".
 */
export function convertToExponential(value: string, denomination: SupportedDenomination): string {
    const exponent = getExponent(denomination);
    // Keep decimal values in exponential form as well, for example 1.5e15.
    return `${value}e${exponent}`;
}

/**
 * Check whether a literal node uses finney or szabo.
 * @param node AST node.
 * @returns True if the node is a finney or szabo literal.
 */
export function hasFinneyOrSzaboDenomination(node: ASTNode): node is Literal {
    if (!(node instanceof Literal)) return false;
    if (node.kind !== LiteralKind.Number) return false;
    const subdenomination = (node as any).subdenomination;
    return isSupportedDenomination(subdenomination);
}

/**
 * Get the denomination of a literal node.
 * @param literal Literal node.
 * @returns Denomination string, or undefined.
 */
export function getDenomination(literal: Literal): string | undefined {
    return (literal as any).subdenomination;
}

/**
 * Check whether a SourceUnit contains finney/szabo literals.
 * @param sourceUnit Source unit.
 * @returns True if at least one finney or szabo literal exists.
 */
export function hasFinneyOrSzaboLiterals(sourceUnit: SourceUnit): boolean {
    const literals = sourceUnit.getChildrenBySelector(
        (node) => hasFinneyOrSzaboDenomination(node)
    );
    return literals.length > 0;
}

/**
 * Return finney/szabo literals from a SourceUnit.
 * @param sourceUnit Source unit.
 * @returns Array of finney/szabo literals.
 */
export function getFinneyOrSzaboLiterals(sourceUnit: SourceUnit): Literal[] {
    return sourceUnit.getChildrenBySelector(
        (node) => hasFinneyOrSzaboDenomination(node)
    ) as Literal[];
}

/**
 * Analyze finney/szabo literals.
 * @param sourceUnit Source unit.
 * @returns Analysis result.
 */
export function analyzeDenominations(sourceUnit: SourceUnit): DenominationInfo[] {
    const results: DenominationInfo[] = [];
    const literals = getFinneyOrSzaboLiterals(sourceUnit);

    for (const literal of literals) {
        const denomination = getDenomination(literal) as SupportedDenomination;
        const originalValue = literal.value;
        const convertedValue = convertToExponential(originalValue, denomination);

        // Walk up the tree to find the enclosing contract and function.
        let contractName = '';
        let functionName = '';

        let parent = literal.parent;
        while (parent) {
            if (parent instanceof FunctionDefinition && !functionName) {
                functionName = parent.name || '<anonymous>';
            }
            if (parent instanceof ContractDefinition && !contractName) {
                contractName = parent.name;
            }
            parent = parent.parent;
        }

        results.push({
            contractName: contractName || '<global>',
            functionName: functionName || '<state>',
            denomination,
            originalValue,
            convertedValue,
            node: literal
        });
    }

    return results;
}

// =============================================================================
// Main Class
// =============================================================================

/**
 * Upgrader that converts finney and szabo denominations to exponential notation.
 */
export class FinneyAndSzaboUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'finneyAndSzabo';
    readonly description = 'Convert finney and szabo denominations to exponential notation';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Convert finney/szabo literals to exponential notation.
     */
    process(node: SourceUnit, context: ASTContext): void {
        if (!hasFinneyOrSzaboLiterals(node)) {
            return;
        }

        const infos = analyzeDenominations(node);

        for (const info of infos) {
            this.convertLiteral(info.node, info.denomination);
        }
    }

    /**
     * Convert a literal node.
     * @param literal Literal to convert.
     * @param denomination Denomination.
     */
    private convertLiteral(literal: Literal, denomination: SupportedDenomination): void {
        const originalValue = literal.value;
        const convertedValue = convertToExponential(originalValue, denomination);

        // Update the value.
        (literal as any).value = convertedValue;

        // Remove the subdenomination.
        (literal as any).subdenomination = undefined;

        console.log(`[APPLIED] FinneyAndSzaboUpgrader: ${originalValue} ${denomination} → ${convertedValue}`);

        // hexValue may also need updating in theory, but for numeric literals it
        // is typically an empty string, so leaving it untouched is fine here.
    }

    /**
     * Run analysis only and return the result.
     * @param node SourceUnit.
     * @returns Analysis result.
     */
    analyze(node: SourceUnit): DenominationResult {
        if (!this.isSupportedNode(node)) {
            return {
                totalDetected: 0,
                totalConverted: 0,
                literals: []
            };
        }

        const infos = analyzeDenominations(node);

        return {
            totalDetected: infos.length,
            totalConverted: 0,
            literals: infos
        };
    }
}

// =============================================================================
// Exports
// =============================================================================

export default FinneyAndSzaboUpgrader;
