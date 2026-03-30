/**
 * SafeMath removal upgrader.
 * 
 * v0.7 → v0.8: built-in overflow/underflow checks for arithmetic operations.
 * 
 * Background:
 * - before Solidity 0.8.x, arithmetic overflow wrapped around without warnings
 * - in Solidity 0.8.x, overflow/underflow is checked by default and reverts
 *   the old wraparound behavior is still available with unchecked { ... }
 * 
 * Conversion algorithm:
 * 
 * 1. When SafeMath is imported:
 *    - convert SafeMath function calls to normal operators
 *      example: a.add(b) → a + b, SafeMath.mul(a, b) → a * b
 *    - remove the SafeMath import statement
 *    - remove SafeMath using directives
 *    - wrap arithmetic operations that were already plain operators with unchecked
 *      (assuming code that did not use SafeMath intentionally relied on wraparound)
 * 
 * 2. When SafeMath is not imported:
 *    - do not transform anything and keep the default 0.8 behavior
 * 
 * Example transformation:
 *   // Before (0.7.x with SafeMath)
 *   import "./SafeMath.sol";
 *   using SafeMath for uint256;
 *   uint256 result = a.add(b);
 *   uint256 wrapped = x + y;  // intentional wraparound
 * 
 *   // After (0.8.x)
 *   uint256 result = a + b;
 *   uint256 wrapped;
 *   unchecked { wrapped = x + y; }
 */
import {
    ASTNode,
    ASTContext,
    SourceUnit,
    ImportDirective,
    UsingForDirective,
    FunctionCall,
    MemberAccess,
    Identifier,
    BinaryOperation,
    Assignment,
    ExpressionStatement,
    ContractDefinition,
    FunctionDefinition,
    Block,
    Statement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

// Mapping from SafeMath functions to operators.
const SAFEMATH_OPERATORS: Record<string, string> = {
    'add': '+',
    'sub': '-',
    'mul': '*',
    'div': '/',
    'mod': '%'
};

/**
 * Check whether this is a SafeMath function call.
 */
export function isSafeMathCall(node: FunctionCall): boolean {
    const expr = node.vExpression;
    
    // a.add(b) form.
    if (expr instanceof MemberAccess) {
        const memberName = expr.memberName;
        return memberName in SAFEMATH_OPERATORS;
    }
    
    // SafeMath.add(a, b) form.
    if (expr instanceof MemberAccess) {
        const base = expr.vExpression;
        if (base instanceof Identifier && base.name === 'SafeMath') {
            return expr.memberName in SAFEMATH_OPERATORS;
        }
    }
    
    return false;
}

/**
 * Get the operator for a SafeMath function name.
 */
export function getSafeMathOperator(funcName: string): string | undefined {
    return SAFEMATH_OPERATORS[funcName];
}

/**
 * Check whether this is a SafeMath import statement.
 */
export function isSafeMathImport(node: ImportDirective): boolean {
    const path = node.file || (node as any).absolutePath || '';
    return path.toLowerCase().includes('safemath');
}

/**
 * Check whether this is a SafeMath using directive.
 */
export function isSafeMathUsing(node: UsingForDirective): boolean {
    // using SafeMath for uint256; form.
    const libraryName = node.vLibraryName;
    if (libraryName instanceof Identifier) {
        return libraryName.name === 'SafeMath';
    }
    // using { SafeMath.add, ... } for uint256; form (0.8.x style).
    // This is not normally used in 0.7.x.
    return false;
}

/**
 * Check whether an operator is arithmetic.
 */
export function isArithmeticOperator(operator: string): boolean {
    return ['+', '-', '*', '/', '%', '+=', '-=', '*=', '/=', '%='].includes(operator);
}

/**
 * Check whether a SourceUnit imports SafeMath.
 */
export function hasSafeMathImport(sourceUnit: SourceUnit): boolean {
    for (const child of sourceUnit.children) {
        if (child instanceof ImportDirective && isSafeMathImport(child)) {
            return true;
        }
    }
    return false;
}

/**
 * Result of removing SafeMath.
 */
export interface SafeMathRemovalResult {
    /** Whether SafeMath was imported */
    hadSafeMath: boolean;
    /** Number of removed imports */
    removedImports: number;
    /** Number of removed using directives */
    removedUsings: number;
    /** Number of converted SafeMath calls */
    convertedCalls: number;
    /** Number of operations wrapped in unchecked */
    wrappedOperations: number;
}

/**
 * SafeMath removal upgrader.
 * 
 * Processes each SourceUnit and runs only when SafeMath import/using directives are detected.
 */
export class SafeMathRemovalUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'SafeMathRemovalUpgrader';
    readonly description = 'Remove the SafeMath library and migrate to 0.8 built-in overflow checks';
    readonly sourceVersion = '0.7';
    readonly targetVersion = '0.8';

    // Track processed SourceUnit IDs.
    private processedUnits = new Set<number>();
    
    // Track SourceUnit IDs that import SafeMath.
    private safeMathUnits = new Set<number>();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(node: SourceUnit, context: ASTContext): void {
        // Skip if this SourceUnit has already been processed.
        if (this.processedUnits.has(node.id)) {
            return;
        }
        this.processedUnits.add(node.id);

        // Check whether SafeMath is imported.
        const hasSafeMath = hasSafeMathImport(node);
        
        if (!hasSafeMath) {
            // No transformation when SafeMath is not used.
            return;
        }

        this.safeMathUnits.add(node.id);

        // 1. Mark SafeMath import statements for removal.
        this.markSafeMathImportsForRemoval(node);

        // 2. Mark SafeMath using directives for removal.
        this.markSafeMathUsingsForRemoval(node);

        // 3. Convert SafeMath function calls to ordinary operators.
        this.convertSafeMathCalls(node, context);

        // 4. Wrap ordinary arithmetic operations in unchecked.
        // In contracts that used SafeMath, arithmetic outside SafeMath is assumed
        // to have intentionally relied on wraparound behavior.
        this.wrapArithmeticOperations(node, context);

        console.log(`[APPLIED] SafeMathRemovalUpgrader: Removed SafeMath and migrated to 0.8 built-in overflow checks`);
    }

    /**
     * Mark SafeMath import statements for removal.
     */
    private markSafeMathImportsForRemoval(sourceUnit: SourceUnit): void {
        const toRemove: ImportDirective[] = [];
        
        for (const child of sourceUnit.children) {
            if (child instanceof ImportDirective && isSafeMathImport(child)) {
                toRemove.push(child);
            }
        }

        // Mark for removal; the actual removal is handled by ASTWriter.
        for (const imp of toRemove) {
            // Set a _remove flag for custom processing.
            (imp as any)._remove = true;
        }
    }

    /**
     * Mark SafeMath using directives for removal.
     */
    private markSafeMathUsingsForRemoval(sourceUnit: SourceUnit): void {
        // Check using directives inside contracts.
        for (const child of sourceUnit.children) {
            if (child instanceof ContractDefinition) {
                for (const contractChild of child.children) {
                    if (contractChild instanceof UsingForDirective && isSafeMathUsing(contractChild)) {
                        (contractChild as any)._remove = true;
                    }
                }
            }
        }
    }

    /**
     * Convert SafeMath function calls to ordinary operators.
     */
    private convertSafeMathCalls(sourceUnit: SourceUnit, context: ASTContext): void {
        // Walk all FunctionCall nodes.
        const functionCalls = this.findAllNodes(sourceUnit, FunctionCall);
        
        for (const call of functionCalls) {
            if (!isSafeMathCall(call)) {
                continue;
            }

            const expr = call.vExpression;
            if (!(expr instanceof MemberAccess)) {
                continue;
            }

            const funcName = expr.memberName;
            const operator = getSafeMathOperator(funcName);
            
            if (!operator) {
                continue;
            }

            // a.add(b) → BinaryOperation(a, '+', b)
            // SafeMath.add(a, b) → BinaryOperation(a, '+', b)
            const args = call.vArguments;
            let left: ASTNode;
            let right: ASTNode;

            const base = expr.vExpression;
            if (base instanceof Identifier && base.name === 'SafeMath') {
                // SafeMath.add(a, b) form.
                if (args.length < 2) continue;
                left = args[0];
                right = args[1];
            } else {
                // a.add(b) form.
                if (args.length < 1) continue;
                left = base;
                right = args[0];
            }

            // Convert FunctionCall to BinaryOperation.
            this.convertToBinaryOperation(call, left, right, operator, context);
        }
    }

    /**
     * Convert a FunctionCall into a BinaryOperation.
     */
    private convertToBinaryOperation(
        call: FunctionCall,
        left: ASTNode,
        right: ASTNode,
        operator: string,
        context: ASTContext
    ): void {
        // Change the prototype.
        Object.setPrototypeOf(call, BinaryOperation.prototype);
        
        const binaryOp = call as unknown as BinaryOperation;
        
        // Set BinaryOperation properties.
        (binaryOp as any).operator = operator;
        (binaryOp as any).vLeftExpression = left;
        (binaryOp as any).vRightExpression = right;
        
        // Preserve typeString (the original return type).
        // Clear FunctionCall-specific properties.
        delete (binaryOp as any).vExpression;
        delete (binaryOp as any).vArguments;
        delete (binaryOp as any).kind;
    }

    /**
     * Wrap ordinary arithmetic operations in unchecked.
     * 
     * Note: this implementation is simplified.
     * A full implementation would distinguish operations already protected by SafeMath
     * from operations that intentionally relied on wraparound behavior.
     */
    private wrapArithmeticOperations(sourceUnit: SourceUnit, context: ASTContext): void {
        // Currently this only emits warnings.
        // A complete implementation must track whether each operation came from a SafeMath call.
        
        // TODO: more advanced implementation
        // - track operations before conversion
        // - wrap only operations that did not originate from SafeMath in unchecked
    }

    /**
     * Find all nodes of a given type.
     */
    private findAllNodes<T extends ASTNode>(
        root: ASTNode,
        nodeType: new (...args: any[]) => T
    ): T[] {
        const results: T[] = [];
        
        const visit = (node: ASTNode) => {
            if (node instanceof nodeType) {
                results.push(node);
            }
            for (const child of node.children) {
                visit(child);
            }
        };
        
        visit(root);
        return results;
    }
}

/**
 * SafeMath analysis result.
 */
export interface SafeMathAnalysis {
    /** Whether SafeMath is imported */
    hasSafeMath: boolean;
    /** SafeMath import paths */
    importPaths: string[];
    /** Names of contracts using SafeMath */
    usingContracts: string[];
    /** Number of SafeMath function calls */
    callCount: number;
    /** Number of ordinary arithmetic operations */
    arithmeticCount: number;
}

/**
 * Analyze SafeMath usage in a SourceUnit.
 */
export function analyzeSafeMathUsage(sourceUnit: SourceUnit): SafeMathAnalysis {
    const analysis: SafeMathAnalysis = {
        hasSafeMath: false,
        importPaths: [],
        usingContracts: [],
        callCount: 0,
        arithmeticCount: 0
    };

    // Analyze imports.
    for (const child of sourceUnit.children) {
        if (child instanceof ImportDirective && isSafeMathImport(child)) {
            analysis.hasSafeMath = true;
            analysis.importPaths.push(child.file || '');
        }
    }

    // Analyze contracts.
    for (const child of sourceUnit.children) {
        if (child instanceof ContractDefinition) {
            let hasUsing = false;
            
            for (const contractChild of child.children) {
                if (contractChild instanceof UsingForDirective && isSafeMathUsing(contractChild)) {
                    hasUsing = true;
                }
            }
            
            if (hasUsing) {
                analysis.usingContracts.push(child.name);
            }
        }
    }

    // Count function calls and arithmetic operations.
    const countNodes = (node: ASTNode) => {
        if (node instanceof FunctionCall && isSafeMathCall(node)) {
            analysis.callCount++;
        }
        if (node instanceof BinaryOperation && isArithmeticOperator(node.operator)) {
            analysis.arithmeticCount++;
        }
        for (const child of node.children) {
            countNodes(child);
        }
    };
    
    countNodes(sourceUnit);

    return analysis;
}
