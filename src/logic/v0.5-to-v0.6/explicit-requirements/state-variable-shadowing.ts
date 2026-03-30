/**
 * State variable shadowing upgrader
 * 
 * Since Solidity 0.6.0, state variable shadowing has been disallowed.
 * A derived contract may declare a state variable x only if none of its base
 * contracts already declares a visible state variable with the same name.
 * 
 * Transformation rules:
 * - Detect derived-contract state variables that match base-contract state variables
 * - Rename the derived variable by prefixing it with _
 * - Rename all references to that variable as well
 * 
 * Example:
 *   // Before (0.5.x)
 *   contract Base {
 *       uint public x = 1;
 *   }
 *   contract Derived is Base {
 *       uint public x = 2;  // Shadowing (error)
 *   }
 *   
 *   // After (0.6.x)
 *   contract Base {
 *       uint public x = 1;
 *   }
 *   contract Derived is Base {
 *       uint public _x = 2;  // Renamed
 *   }
 * 
 * Reference: https://docs.soliditylang.org/en/v0.6.0/060-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    ContractDefinition,
    VariableDeclaration,
    Identifier,
    MemberAccess
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Collect all base-contract state variable names across the inheritance chain.
 */
function collectBaseStateVariables(contract: ContractDefinition): Set<string> {
    const variables = new Set<string>();
    
    // vLinearizedBaseContracts contains the full inheritance chain.
    // Skip the first item because it is the contract itself.
    if (contract.vLinearizedBaseContracts) {
        for (let i = 1; i < contract.vLinearizedBaseContracts.length; i++) {
            const baseContract = contract.vLinearizedBaseContracts[i];
            if (baseContract.vStateVariables) {
                for (const stateVar of baseContract.vStateVariables) {
                    // Private variables are not visible in derived contracts.
                    if (stateVar.visibility !== 'private') {
                        variables.add(stateVar.name);
                    }
                }
            }
        }
    }
    
    return variables;
}

/**
 * Find state variables in the contract that shadow base variables.
 */
function findShadowingStateVariables(
    contract: ContractDefinition,
    baseVariables: Set<string>
): VariableDeclaration[] {
    const shadowingVars: VariableDeclaration[] = [];
    
    if (!contract.vStateVariables) {
        return shadowingVars;
    }
    
    for (const stateVar of contract.vStateVariables) {
        if (baseVariables.has(stateVar.name)) {
            shadowingVars.push(stateVar);
        }
    }
    
    return shadowingVars;
}

/**
 * Rename identifier references within a contract.
 */
function renameIdentifiersInContract(
    contract: ContractDefinition,
    renamedMap: Map<number, string>
): void {
    // Traverse every node in the contract.
    const walkNode = (node: ASTNode) => {
        // Identifier: variable reference.
        if (node instanceof Identifier) {
            const refId = node.referencedDeclaration;
            if (refId !== undefined && renamedMap.has(refId)) {
                node.name = renamedMap.get(refId)!;
            }
        }
        
        // MemberAccess: patterns such as this.x or contract.x.
        if (node instanceof MemberAccess) {
            const refId = node.referencedDeclaration;
            if (refId !== undefined && renamedMap.has(refId)) {
                node.memberName = renamedMap.get(refId)!;
            }
        }
        
        // Recurse into children.
        for (const child of node.children) {
            walkNode(child);
        }
    };
    
    walkNode(contract);
}

/**
 * Generate a new name that does not collide.
 */
function generateNewName(
    originalName: string,
    existingNames: Set<string>,
    baseVariables: Set<string>
): string {
    let newName = '_' + originalName;
    while (existingNames.has(newName) || baseVariables.has(newName)) {
        newName = '_' + newName;
    }
    return newName;
}

/**
 * Duck-type check for ContractDefinition.
 */
function isContractDefinition(node: any): boolean {
    return node &&
        (node instanceof ContractDefinition ||
         (Array.isArray(node.vStateVariables) &&
          Array.isArray(node.vLinearizedBaseContracts)));
}

export class StateVariableShadowingUpgrader extends BaseASTUpgrader<ContractDefinition> {
    readonly name = 'stateVariableShadowing';
    readonly description = 'Rename state variables that shadow base contract variables (0.5 → 0.6)';
    readonly sourceVersion = '0.5';
    readonly targetVersion = '0.6';

    isSupportedNode(node: ASTNode): node is ContractDefinition {
        if (!isContractDefinition(node)) {
            return false;
        }
        
        const contract = node as any;
        
        // No inheritance means there is nothing to check.
        if (!contract.vLinearizedBaseContracts || contract.vLinearizedBaseContracts.length <= 1) {
            return false;
        }
        
        // Collect base-contract state variables.
        const baseVariables = collectBaseStateVariables(contract);
        
        if (baseVariables.size === 0) {
            return false;
        }
        
        // Check whether any variables shadow base variables.
        const shadowingVars = findShadowingStateVariables(contract, baseVariables);
        
        return shadowingVars.length > 0;
    }

    process(node: ContractDefinition, _context: ASTContext): void {
        // Collect base-contract state variables.
        const baseVariables = collectBaseStateVariables(node);
        
        if (baseVariables.size === 0) {
            return;
        }
        
        // Find shadowing variables.
        const shadowingVars = findShadowingStateVariables(node, baseVariables);
        
        if (shadowingVars.length === 0) {
            return;
        }
        
        // Collect current contract variable names.
        const existingNames = new Set<string>();
        if (node.vStateVariables) {
            for (const stateVar of node.vStateVariables) {
                existingNames.add(stateVar.name);
            }
        }
        
        // Build the rename map (variable ID → new name).
        const renamedMap = new Map<number, string>();
        
        for (const shadowingVar of shadowingVars) {
            const newName = generateNewName(
                shadowingVar.name,
                existingNames,
                baseVariables
            );
            
            // Update the existing-name set.
            existingNames.add(newName);
            
            // Add to the rename map.
            renamedMap.set(shadowingVar.id, newName);
            
            console.log(`[StateVariableShadowing] Renaming '${shadowingVar.name}' → '${newName}' in contract '${node.name}'`);
            
            // Rename the declaration itself.
            shadowingVar.name = newName;
        }
        
        // Rename references inside the contract.
        if (renamedMap.size > 0) {
            renameIdentifiersInContract(node, renamedMap);
        }
    }
}
