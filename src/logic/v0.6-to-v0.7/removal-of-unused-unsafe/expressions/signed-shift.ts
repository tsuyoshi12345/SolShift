/**
 * SignedShiftUpgrader
 * 
 * v0.6 -> v0.7: signed types are no longer allowed in shift operations
 * 
 * Change summary:
 * - Previously, shifting by a negative amount was allowed but reverted at runtime
 * - Now, using a signed type in a shift operation is a compile-time error
 * 
 * Example:
 * ```solidity
 * // 0.6.x - compiles, but reverts at runtime for negative values
 * function shift(uint256 x, int256 y) public pure returns (uint256) {
 *     return x << y;
 * }
 * 
 * // 0.7.x - compile-time error, explicit cast required
 * function shift(uint256 x, int256 y) public pure returns (uint256) {
 *     require(y >= 0, "Negative shift amount");
 *     return x << uint256(y);
 * }
 * ```
 * 
 * Algorithm:
 * 1. Detect BinaryOperation nodes using << or >>
 * 2. Check whether the right operand is a signed integer type
 * 3. Replace with a helper function call or insert require + cast logic
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    BinaryOperation,
    Expression,
    ContractKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

// =============================================================================
// Type definitions
// =============================================================================

/**
 * Information about a signed shift.
 */
export interface SignedShiftInfo {
    /** Contract name. */
    contractName: string;
    /** Function name. */
    functionName: string;
    /** Operator. */
    operator: '<<' | '>>';
    /** Left operand type. */
    leftType: string;
    /** Right operand type. */
    rightType: string;
    /** Original expression. */
    originalExpression: string;
}

/**
 * Conversion result.
 */
export interface SignedShiftResult {
    /** Number of detected shift operations. */
    totalDetected: number;
    /** Number of converted shift operations. */
    totalConverted: number;
    /** Details of detected operations. */
    shifts: SignedShiftInfo[];
    /** Contracts that require helper functions. */
    contractsNeedingHelper: string[];
}

// =============================================================================
// Constants
// =============================================================================

/**
 * Pattern for signed integer types.
 */
const SIGNED_INT_PATTERN = /^int(\d+)?$/;

/**
 * Helper function name for left shifts.
 */
const SAFE_LEFT_SHIFT_NAME = '_safeLeftShift';

/**
 * Helper function name for right shifts.
 */
const SAFE_RIGHT_SHIFT_NAME = '_safeRightShift';

/**
 * Template for the left-shift helper function.
 */
export const SAFE_LEFT_SHIFT_TEMPLATE = `
    /**
     * @dev Safe left shift with signed amount (0.7.0+ compatibility)
     * Reverts if shift amount is negative (maintains pre-0.7.0 behavior)
     */
    function ${SAFE_LEFT_SHIFT_NAME}(uint256 x, int256 y) internal pure returns (uint256) {
        require(y >= 0, "Negative shift amount");
        return x << uint256(y);
    }
`;

/**
 * Template for the right-shift helper function.
 */
export const SAFE_RIGHT_SHIFT_TEMPLATE = `
    /**
     * @dev Safe right shift with signed amount (0.7.0+ compatibility)
     * Reverts if shift amount is negative (maintains pre-0.7.0 behavior)
     */
    function ${SAFE_RIGHT_SHIFT_NAME}(uint256 x, int256 y) internal pure returns (uint256) {
        require(y >= 0, "Negative shift amount");
        return x >> uint256(y);
    }
`;

// =============================================================================
// Main class
// =============================================================================

export class SignedShiftUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'SignedShiftUpgrader';
    readonly description = 'Convert shift operations that use signed types into safe helper function calls';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    private result: SignedShiftResult = {
        totalDetected: 0,
        totalConverted: 0,
        shifts: [],
        contractsNeedingHelper: []
    };

    /**
     * Only SourceUnit nodes are supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process the SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.result = {
            totalDetected: 0,
            totalConverted: 0,
            shifts: [],
            contractsNeedingHelper: []
        };

        // Get all contract definitions.
        const contracts = sourceUnit.getChildrenBySelector(
            node => node instanceof ContractDefinition
        ) as ContractDefinition[];

        for (const contract of contracts) {
            // Libraries and interfaces are also processed.
            this.processContract(contract);
        }
    }

    /**
     * Process a single contract.
     */
    private processContract(contract: ContractDefinition): void {
        let hasSignedShift = false;
        let needsLeftShiftHelper = false;
        let needsRightShiftHelper = false;

        // Get all BinaryOperation nodes.
        const binaryOps = contract.getChildrenBySelector(
            node => node instanceof BinaryOperation
        ) as BinaryOperation[];

        for (const binaryOp of binaryOps) {
            const shiftInfo = this.analyzeShiftOperation(binaryOp, contract);
            if (shiftInfo) {
                hasSignedShift = true;
                this.result.totalDetected++;
                this.result.shifts.push(shiftInfo);

                // Record which helper functions are needed.
                if (shiftInfo.operator === '<<') {
                    needsLeftShiftHelper = true;
                } else {
                    needsRightShiftHelper = true;
                }

                // Mark the node for conversion.
                this.markForConversion(binaryOp, shiftInfo);
                this.result.totalConverted++;
            }
        }

        // Record contracts that need helper functions.
        if (hasSignedShift) {
            this.result.contractsNeedingHelper.push(contract.name);

            // Mark which helper functions need to be added.
            const helpers: string[] = [];
            if (needsLeftShiftHelper) {
                helpers.push('leftShift');
            }
            if (needsRightShiftHelper) {
                helpers.push('rightShift');
            }
            this.markHelperNeeded(contract, helpers);
        }
    }

    /**
     * Analyze a shift operation.
     */
    private analyzeShiftOperation(
        binaryOp: BinaryOperation,
        contract: ContractDefinition
    ): SignedShiftInfo | undefined {
        const operator = binaryOp.operator;

        // Check whether this is a shift operator.
        if (operator !== '<<' && operator !== '>>') {
            return undefined;
        }

        // Get the type of the right operand.
        const rightExpr = binaryOp.vRightExpression;
        const rightType = this.getExpressionType(rightExpr);

        // Check whether it is a signed integer.
        if (!this.isSignedIntType(rightType)) {
            return undefined;
        }

        // Get the type of the left operand.
        const leftExpr = binaryOp.vLeftExpression;
        const leftType = this.getExpressionType(leftExpr);

        // Get the containing function name.
        const functionName = this.getContainingFunctionName(binaryOp);

        return {
            contractName: contract.name,
            functionName,
            operator: operator as '<<' | '>>',
            leftType,
            rightType,
            originalExpression: this.getExpressionString(binaryOp)
        };
    }

    /**
     * Get the type of an expression.
     */
    private getExpressionType(expr: Expression): string {
        // Read the type from typeString when available.
        if (expr.typeString) {
            return expr.typeString;
        }

        // Fall back to vType when available.
        if ((expr as any).vType && (expr as any).vType.typeString) {
            return (expr as any).vType.typeString;
        }

        return 'unknown';
    }

    /**
     * Check whether a type is a signed integer type.
     */
    private isSignedIntType(typeName: string): boolean {
        // Normalize.
        const normalized = typeName.trim();

        // Check int, int8, int16, ..., int256.
        if (SIGNED_INT_PATTERN.test(normalized)) {
            return true;
        }

        // Fully qualified names such as "int256".
        if (normalized === 'int') {
            return true;
        }

        return false;
    }

    /**
     * Get the name of the containing function.
     */
    private getContainingFunctionName(node: ASTNode): string {
        let current: ASTNode | undefined = node;

        while (current) {
            if (current instanceof FunctionDefinition) {
                return current.name || '<constructor>';
            }
            current = current.parent;
        }

        return '<unknown>';
    }

    /**
     * Get a string representation of an expression.
     */
    private getExpressionString(binaryOp: BinaryOperation): string {
        // Generate a simple string representation.
        const left = this.getSimpleExpressionString(binaryOp.vLeftExpression);
        const right = this.getSimpleExpressionString(binaryOp.vRightExpression);
        return `${left} ${binaryOp.operator} ${right}`;
    }

    /**
     * Get a simple string representation of an expression.
     */
    private getSimpleExpressionString(expr: Expression): string {
        // Identifier case.
        if ((expr as any).name) {
            return (expr as any).name;
        }

        // Literal case.
        if ((expr as any).value !== undefined) {
            return String((expr as any).value);
        }

        // Fallback.
        return '<expr>';
    }

    /**
     * Mark a node for conversion.
     */
    private markForConversion(binaryOp: BinaryOperation, info: SignedShiftInfo): void {
        // Attach conversion metadata to the AST.
        const helperName = info.operator === '<<' 
            ? SAFE_LEFT_SHIFT_NAME 
            : SAFE_RIGHT_SHIFT_NAME;

        (binaryOp as any).__signedShiftConversion = {
            helperName,
            info
        };
    }

    /**
     * Mark that helper functions are needed.
     */
    private markHelperNeeded(contract: ContractDefinition, helpers: string[]): void {
        (contract as any).__signedShiftHelpers = helpers;
    }

    /**
     * Get the conversion result.
     */
    getResult(): SignedShiftResult {
        return { ...this.result };
    }
}

// =============================================================================
// Utility functions
// =============================================================================

/**
 * Check whether a type is a signed integer.
 */
export function isSignedIntegerType(typeName: string): boolean {
    const normalized = typeName.trim();
    return SIGNED_INT_PATTERN.test(normalized) || normalized === 'int';
}

/**
 * Check whether a BinaryOperation is a signed shift.
 */
export function isSignedShiftOperation(binaryOp: BinaryOperation): boolean {
    const operator = binaryOp.operator;

    // Check whether this is a shift operator.
    if (operator !== '<<' && operator !== '>>') {
        return false;
    }

    // Check the type of the right operand.
    const rightExpr = binaryOp.vRightExpression;
    const rightType = rightExpr.typeString || '';

    return isSignedIntegerType(rightType);
}

/**
 * Check whether a contract contains signed shifts.
 */
export function hasSignedShift(contract: ContractDefinition): boolean {
    const binaryOps = contract.getChildrenBySelector(
        node => node instanceof BinaryOperation
    ) as BinaryOperation[];

    return binaryOps.some(op => isSignedShiftOperation(op));
}

/**
 * Get signed shift operations inside a contract.
 */
export function getSignedShiftOperations(contract: ContractDefinition): BinaryOperation[] {
    const binaryOps = contract.getChildrenBySelector(
        node => node instanceof BinaryOperation
    ) as BinaryOperation[];

    return binaryOps.filter(op => isSignedShiftOperation(op));
}

/**
 * Analyze signed shifts in a SourceUnit.
 */
export function analyzeSignedShifts(sourceUnit: SourceUnit): SignedShiftResult {
    const result: SignedShiftResult = {
        totalDetected: 0,
        totalConverted: 0,
        shifts: [],
        contractsNeedingHelper: []
    };

    const contracts = sourceUnit.getChildrenBySelector(
        node => node instanceof ContractDefinition
    ) as ContractDefinition[];

    for (const contract of contracts) {
        const shiftOps = getSignedShiftOperations(contract);

        if (shiftOps.length > 0) {
            result.contractsNeedingHelper.push(contract.name);
        }

        for (const op of shiftOps) {
            result.totalDetected++;

            const leftType = op.vLeftExpression.typeString || 'unknown';
            const rightType = op.vRightExpression.typeString || 'unknown';
            const functionName = getContainingFunctionName(op);

            result.shifts.push({
                contractName: contract.name,
                functionName,
                operator: op.operator as '<<' | '>>',
                leftType,
                rightType,
                originalExpression: `<expr> ${op.operator} <expr>`
            });
        }
    }

    result.totalConverted = result.totalDetected;
    return result;
}

/**
 * Get the name of the function containing a node.
 */
function getContainingFunctionName(node: ASTNode): string {
    let current: ASTNode | undefined = node;

    while (current) {
        if (current instanceof FunctionDefinition) {
            return current.name || '<constructor>';
        }
        current = current.parent;
    }

    return '<unknown>';
}

/**
 * Get the helper function template.
 */
export function getHelperFunctionTemplate(operator: '<<' | '>>'): string {
    return operator === '<<' ? SAFE_LEFT_SHIFT_TEMPLATE : SAFE_RIGHT_SHIFT_TEMPLATE;
}

/**
 * Get the helper function name.
 */
export function getHelperFunctionName(operator: '<<' | '>>'): string {
    return operator === '<<' ? SAFE_LEFT_SHIFT_NAME : SAFE_RIGHT_SHIFT_NAME;
}

/**
 * Generate the converted expression.
 */
export function generateConvertedExpression(
    leftExpr: string,
    rightExpr: string,
    operator: '<<' | '>>'
): string {
    const helperName = getHelperFunctionName(operator);
    return `${helperName}(${leftExpr}, ${rightExpr})`;
}

/**
 * Generate an inline conversion without helper functions.
 */
export function generateInlineConversion(
    leftExpr: string,
    rightExpr: string,
    operator: '<<' | '>>'
): string {
    // Conversion with a require check.
    // Note: this cannot be used directly at expression level,
    // so in practice a statement-level conversion is required.
    return `(${rightExpr} >= 0 ? ${leftExpr} ${operator} uint256(${rightExpr}) : revert("Negative shift"))`;
}
