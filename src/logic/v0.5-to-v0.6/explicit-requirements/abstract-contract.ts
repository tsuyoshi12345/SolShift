/**
 * Abstract contract upgrader
 * 
 * In Solidity 0.6.0 and later, contracts that do not implement all functions
 * must be explicitly marked with the `abstract` keyword.
 * 
 * Transformation rules:
 * - Before 0.5.x: contracts with unimplemented functions were implicitly abstract
 * - Since 0.6.0: contracts with unimplemented functions require the `abstract` keyword
 * 
 * Detection criteria:
 * 1. ContractDefinition.fullyImplemented is false
 * 2. The contract is not already marked abstract
 * 
 * Example:
 *   // Before (0.5.x)
 *   contract MyAbstract {
 *       function foo() public returns (uint);
 *   }
 *   
 *   // After (0.6.x)
 *   abstract contract MyAbstract {
 *       function foo() public returns (uint);
 *   }
 * 
 * Notes:
 * - abstract contracts cannot be created with the `new` operator
 * - abstract contracts do not generate bytecode
 * - interfaces are automatically abstract, so they are excluded
 */
import {
    ASTNode,
    ASTContext,
    ContractDefinition,
    ContractKind,
    FunctionDefinition
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Determine whether a contract requires the abstract keyword.
 */
function needsAbstractKeyword(node: ASTNode): node is ContractDefinition {
    if (!(node instanceof ContractDefinition)) {
        return false;
    }
    
    // Interfaces are already abstract, so they are excluded.
    if (node.kind === ContractKind.Interface) {
        return false;
    }
    
    // Libraries cannot be marked abstract.
    if (node.kind === ContractKind.Library) {
        return false;
    }
    
    // Already marked abstract.
    if (node.abstract) {
        return false;
    }
    
    // If fullyImplemented is false, the abstract keyword is required.
    // fullyImplemented indicates whether the contract implements all functions.
    if (node.fullyImplemented === false) {
        return true;
    }
    
    // If fullyImplemented is missing, manually check for unimplemented functions.
    // This supports older AST formats.
    return hasUnimplementedFunctions(node);
}

/**
 * Check whether a contract has unimplemented functions.
 */
function hasUnimplementedFunctions(contract: ContractDefinition): boolean {
    for (const child of contract.vFunctions) {
        // No function body means the function is unimplemented.
        if (!child.vBody && !child.virtual) {
            // Functions without a body are still treated as unimplemented.
            // In 0.6+, some virtual functions may legally omit an implementation,
            // but the check stays conservative here.
        }
        
        // implemented explicitly marked false.
        if (child.implemented === false) {
            return true;
        }
        
        // vBody is missing and the function is not external.
        if (!child.vBody && child.visibility !== 'external') {
            // Exclude constructors and fallback-style entries.
            if (child.kind === 'function' || child.kind === undefined) {
                return true;
            }
        }
    }
    
    return false;
}

/**
 * Abstract contract upgrader
 * 
 * Adds the `abstract` keyword to contracts with unimplemented functions.
 */
export class AbstractContractUpgrader extends BaseASTUpgrader<ContractDefinition> {
    readonly name = 'abstractContract';
    readonly description = 'Add abstract keyword to contracts with unimplemented functions (0.5 → 0.6)';
    readonly sourceVersion = '0.5';
    readonly targetVersion = '0.6';

    /**
     * Determine whether this upgrader can process the node.
     */
    isSupportedNode(node: ASTNode): node is ContractDefinition {
        return needsAbstractKeyword(node);
    }

    /**
     * Process the node and add the abstract keyword.
     */
    process(node: ContractDefinition, context: ASTContext): void {
        if (!this.isSupportedNode(node)) {
            return;
        }

        const contract = node as ContractDefinition;
        
        // Set the abstract flag.
        (contract as any).abstract = true;
        
        // Log the change.
        console.log(`[AbstractContract] Added 'abstract' keyword to contract '${contract.name}'`);
        
        // Extra detail: log which functions are unimplemented.
        this.logUnimplementedFunctions(contract);
    }

    /**
     * Log information about unimplemented functions.
     */
    private logUnimplementedFunctions(contract: ContractDefinition): void {
        const unimplementedFuncs: string[] = [];
        
        for (const func of contract.vFunctions) {
            if (func.implemented === false || (!func.vBody && func.kind !== 'constructor')) {
                unimplementedFuncs.push(func.name || '(anonymous)');
            }
        }
        
        if (unimplementedFuncs.length > 0) {
            console.log(`   Unimplemented functions: ${unimplementedFuncs.join(', ')}`);
        }
    }
}

// Default export
export default AbstractContractUpgrader;
