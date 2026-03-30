/**
 * DuplicateEventsUpgrader
 * 
 * v0.6 -> v0.7: duplicate events are no longer allowed in the same
 * inheritance hierarchy
 * 
 * Starting with Solidity 0.7.0, it is forbidden to define multiple events
 * with the same name and parameter types within the same inheritance hierarchy.
 * 
 * Conversion rule:
 * - Remove child event definitions that have the same signature as an event
 *   already defined in a parent contract
 * 
 * Conversion algorithm:
 * 1. Resolve the inheritance tree using linearizedBaseContracts
 * 2. Collect parent event signatures: event name + parameter types
 * 3. If a child event duplicates a parent signature, remove it
 * 
 * Example:
 *   // Before (0.6.x)
 *   contract Parent {
 *       event Transfer(address from, address to, uint256 amount);
 *   }
 *   
 *   contract Child is Parent {
 *       event Transfer(address from, address to, uint256 amount); // duplicate
 *   }
 *   
 *   // After (0.7.x)
 *   contract Parent {
 *       event Transfer(address from, address to, uint256 amount);
 *   }
 *   
 *   contract Child is Parent {
 *       // The Transfer event is inherited from the parent, so the duplicate definition is removed.
 *   }
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    ContractKind,
    EventDefinition,
    VariableDeclaration
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Event signature information.
 */
export interface EventSignature {
    /** Event name. */
    name: string;
    /** List of parameter types. */
    parameterTypes: string[];
    /** Full signature string, for example "Transfer(address,address,uint256)". */
    signature: string;
}

/**
 * Duplicate event information.
 */
export interface DuplicateEventInfo {
    /** Contract name. */
    contractName: string;
    /** Event name. */
    eventName: string;
    /** Event signature. */
    signature: string;
    /** Parent contract name. */
    parentContractName: string;
}

/**
 * Result of duplicate-event conversion.
 */
export interface DuplicateEventsResult {
    /** Number of removed events. */
    totalRemoved: number;
    /** Details of removed events. */
    removedEvents: DuplicateEventInfo[];
}

/**
 * Duplicate event upgrader.
 * 
 * Removes duplicate event definitions from the same inheritance hierarchy.
 */
export class DuplicateEventsUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'DuplicateEventsUpgrader';
    readonly description = 'Remove duplicate event definitions from the same inheritance hierarchy';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    // Conversion result
    private result: DuplicateEventsResult = {
        totalRemoved: 0,
        removedEvents: []
    };

    // Contract definition cache (ID -> ContractDefinition)
    private contractCache: Map<number, ContractDefinition> = new Map();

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
        // Reset the result.
        this.result = {
            totalRemoved: 0,
            removedEvents: []
        };

        // Build the contract cache.
        this.buildContractCache(sourceUnit, context);

        // Get all contract definitions.
        const contracts = sourceUnit.getChildrenBySelector(
            node => node instanceof ContractDefinition
        ) as ContractDefinition[];

        for (const contract of contracts) {
            // Libraries and interfaces are excluded because their inheritance handling differs.
            if (contract.kind === ContractKind.Library) {
                continue;
            }

            this.processContract(contract, context);
        }
    }

    /**
     * Build the contract cache.
     */
    private buildContractCache(sourceUnit: SourceUnit, context: ASTContext): void {
        this.contractCache.clear();

        const contracts = sourceUnit.getChildrenBySelector(
            node => node instanceof ContractDefinition
        ) as ContractDefinition[];

        for (const contract of contracts) {
            this.contractCache.set(contract.id, contract);
        }

        // Other contracts can also be resolved from context when needed.
        // Note: depending on usage, nodes may be available through context.map.
    }

    /**
     * Process a contract.
     */
    private processContract(contract: ContractDefinition, context: ASTContext): void {
        // Collect event signatures from parent contracts.
        const parentEventSignatures = this.collectParentEventSignatures(contract, context);

        if (parentEventSignatures.size === 0) {
            return; // Nothing to do if no parent events exist.
        }

        // Check events declared in the current contract.
        const eventsToRemove: EventDefinition[] = [];

        for (const event of contract.vEvents) {
            const signature = this.getEventSignature(event);
            const parentInfo = parentEventSignatures.get(signature.signature);

            if (parentInfo) {
                eventsToRemove.push(event);
                this.result.removedEvents.push({
                    contractName: contract.name,
                    eventName: event.name,
                    signature: signature.signature,
                    parentContractName: parentInfo.contractName
                });
            }
        }

        // Remove duplicate events.
        for (const event of eventsToRemove) {
            this.removeEvent(contract, event);
            this.result.totalRemoved++;

            console.log(
                `[DuplicateEvents] ${contract.name}.${event.name}: ` +
                `removed duplicate event (already defined in parent)`
            );
        }
    }

    /**
     * Collect event signatures from parent contracts.
     */
    private collectParentEventSignatures(
        contract: ContractDefinition,
        context: ASTContext
    ): Map<string, { contractName: string; event: EventDefinition }> {
        const signatures = new Map<string, { contractName: string; event: EventDefinition }>();

        // Use linearizedBaseContracts, skipping the first entry because it is the contract itself.
        const baseContracts = contract.linearizedBaseContracts || [];
        
        for (let i = 1; i < baseContracts.length; i++) {
            const baseContractId = baseContracts[i];
            const baseContract = this.getContractById(baseContractId, context);

            if (!baseContract) {
                continue;
            }

            for (const event of baseContract.vEvents) {
                const signature = this.getEventSignature(event);
                
                // Prefer the first definition found, which corresponds to the nearest parent in linearized order.
                if (!signatures.has(signature.signature)) {
                    signatures.set(signature.signature, {
                        contractName: baseContract.name,
                        event
                    });
                }
            }
        }

        return signatures;
    }

    /**
     * Resolve a ContractDefinition by contract ID.
     */
    private getContractById(id: number, context: ASTContext): ContractDefinition | undefined {
        // Check the cache first.
        if (this.contractCache.has(id)) {
            return this.contractCache.get(id);
        }

        // Fall back to resolving it through context.
        const node = context.locate(id);
        if (node instanceof ContractDefinition) {
            this.contractCache.set(id, node);
            return node;
        }

        return undefined;
    }

    /**
     * Get the signature of an event.
     */
    private getEventSignature(event: EventDefinition): EventSignature {
        const parameterTypes = event.vParameters.vParameters.map(param => 
            this.getParameterTypeName(param)
        );

        const signature = `${event.name}(${parameterTypes.join(',')})`;

        return {
            name: event.name,
            parameterTypes,
            signature
        };
    }

    /**
     * Get the type name of a parameter.
     */
    private getParameterTypeName(param: VariableDeclaration): string {
        // Use vType.typeString when available.
        if (param.vType) {
            // Extract a normalized type from typeString.
            const typeString = (param.vType as any).typeString || '';
            return this.normalizeTypeName(typeString);
        }

        // Fall back to the direct typeString property.
        if ((param as any).typeString) {
            return this.normalizeTypeName((param as any).typeString);
        }

        // Fall back to typeName.
        if ((param as any).typeName) {
            return this.getTypeNameString((param as any).typeName);
        }

        return 'unknown';
    }

    /**
     * Get a type-name string from a typeName node.
     */
    private getTypeNameString(typeName: any): string {
        if (!typeName) {
            return 'unknown';
        }

        // ElementaryTypeName (uint256, address, etc.)
        if (typeName.nodeType === 'ElementaryTypeName' || typeName.name) {
            return typeName.name || typeName.typeString || 'unknown';
        }

        // UserDefinedTypeName (struct, enum, contract types)
        if (typeName.nodeType === 'UserDefinedTypeName') {
            return typeName.namePath || typeName.name || 
                   (typeName.pathNode && typeName.pathNode.name) || 'unknown';
        }

        // ArrayTypeName
        if (typeName.nodeType === 'ArrayTypeName') {
            const baseType = this.getTypeNameString(typeName.baseType);
            return `${baseType}[]`;
        }

        // Mapping
        if (typeName.nodeType === 'Mapping') {
            const keyType = this.getTypeNameString(typeName.keyType);
            const valueType = this.getTypeNameString(typeName.valueType);
            return `mapping(${keyType} => ${valueType})`;
        }

        return typeName.typeString || 'unknown';
    }

    /**
     * Normalize a type name.
     */
    private normalizeTypeName(typeName: string): string {
        // Leave types like "uint256" unchanged.
        // Convert forms such as "contract Token" to "address".
        
        if (typeName.startsWith('contract ')) {
            return 'address';
        }
        
        if (typeName.startsWith('struct ')) {
            // struct MyStruct -> MyStruct
            return typeName.replace('struct ', '');
        }

        if (typeName.startsWith('enum ')) {
            // enum MyEnum -> uint8
            return 'uint8';
        }

        // Normalize shorthand int and uint.
        if (typeName === 'int') return 'int256';
        if (typeName === 'uint') return 'uint256';

        return typeName;
    }

    /**
     * Remove an event from a contract.
     */
    private removeEvent(contract: ContractDefinition, event: EventDefinition): void {
        // Remove the event node from the AST.
        contract.removeChild(event);
    }

    /**
     * Get the conversion result.
     */
    getResult(): DuplicateEventsResult {
        return { ...this.result };
    }
}

// =============================================================================
// Utility functions
// =============================================================================

/**
 * Compute an event signature.
 */
export function getEventSignatureString(event: EventDefinition): string {
    const parameterTypes = event.vParameters.vParameters.map(param => {
        if (param.vType) {
            const typeString = (param.vType as any).typeString || '';
            return normalizeEventTypeName(typeString);
        }
        if ((param as any).typeString) {
            return normalizeEventTypeName((param as any).typeString);
        }
        return 'unknown';
    });

    return `${event.name}(${parameterTypes.join(',')})`;
}

/**
 * Normalize a type name for event signatures.
 */
export function normalizeEventTypeName(typeName: string): string {
    if (typeName.startsWith('contract ')) {
        return 'address';
    }
    if (typeName.startsWith('struct ')) {
        return typeName.replace('struct ', '');
    }
    if (typeName.startsWith('enum ')) {
        return 'uint8';
    }
    if (typeName === 'int') return 'int256';
    if (typeName === 'uint') return 'uint256';
    return typeName;
}

/**
 * Check whether a contract contains duplicate events.
 */
export function hasDuplicateEvents(
    contract: ContractDefinition,
    contractCache: Map<number, ContractDefinition>
): boolean {
    const parentSignatures = new Set<string>();

    // Collect events from parent contracts.
    const baseContracts = contract.linearizedBaseContracts || [];
    for (let i = 1; i < baseContracts.length; i++) {
        const baseContract = contractCache.get(baseContracts[i]);
        if (baseContract) {
            for (const event of baseContract.vEvents) {
                parentSignatures.add(getEventSignatureString(event));
            }
        }
    }

    // Check events in the current contract.
    for (const event of contract.vEvents) {
        if (parentSignatures.has(getEventSignatureString(event))) {
            return true;
        }
    }

    return false;
}

/**
 * Get the list of duplicate events.
 */
export function getDuplicateEvents(
    contract: ContractDefinition,
    contractCache: Map<number, ContractDefinition>
): DuplicateEventInfo[] {
    const duplicates: DuplicateEventInfo[] = [];
    const parentSignatures = new Map<string, string>();

    // Collect events from parent contracts.
    const baseContracts = contract.linearizedBaseContracts || [];
    for (let i = 1; i < baseContracts.length; i++) {
        const baseContract = contractCache.get(baseContracts[i]);
        if (baseContract) {
            for (const event of baseContract.vEvents) {
                const sig = getEventSignatureString(event);
                if (!parentSignatures.has(sig)) {
                    parentSignatures.set(sig, baseContract.name);
                }
            }
        }
    }

    // Check events in the current contract.
    for (const event of contract.vEvents) {
        const sig = getEventSignatureString(event);
        const parentName = parentSignatures.get(sig);
        if (parentName) {
            duplicates.push({
                contractName: contract.name,
                eventName: event.name,
                signature: sig,
                parentContractName: parentName
            });
        }
    }

    return duplicates;
}

/**
 * Analyze duplicate event information in a SourceUnit.
 */
export function analyzeDuplicateEvents(sourceUnit: SourceUnit): DuplicateEventsResult {
    const result: DuplicateEventsResult = {
        totalRemoved: 0,
        removedEvents: []
    };

    // Build the contract cache.
    const contractCache = new Map<number, ContractDefinition>();
    const contracts = sourceUnit.getChildrenBySelector(
        node => node instanceof ContractDefinition
    ) as ContractDefinition[];

    for (const contract of contracts) {
        contractCache.set(contract.id, contract);
    }

    // Check each contract.
    for (const contract of contracts) {
        if (contract.kind === ContractKind.Library) {
            continue;
        }

        const duplicates = getDuplicateEvents(contract, contractCache);
        result.removedEvents.push(...duplicates);
        result.totalRemoved += duplicates.length;
    }

    return result;
}
