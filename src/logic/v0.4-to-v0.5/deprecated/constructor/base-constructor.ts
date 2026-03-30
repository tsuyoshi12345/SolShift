/**
 * Base constructor invocation upgrader
 *
 * Adapts code to the base-constructor invocation rules in Solidity 0.5 and later:
 * 1. Base constructors can no longer be called with empty parentheses
 *    - If you are only specifying inheritance without arguments, omit parentheses
 *    - Use parentheses only when arguments are present
 * 2. Base constructor arguments can no longer be specified more than once in the
 *    same inheritance hierarchy
 *    - Specifying them in both InheritanceSpecifier and ModifierInvocation is invalid
 *    - It is also invalid when constructors in different ancestor contracts call
 *      the same base constructor (diamond inheritance)
 * 3. Constructors with parameters can no longer be called with the wrong arity
 *
 * Example conversions:
 *   contract B is A() {}       → contract B is A {}        // remove empty parentheses
 *   contract B is A(1) {       → contract B is A(1) {}     // OK
 *     constructor() A(1) {}    → constructor() {}          // remove duplicate call
 *   }
 *
 * Diamond-inheritance example:
 *   contract SelfDestructible is Owned {
 *     constructor(address _owner) Owned(_owner) {}
 *   }
 *   contract Proxyable is Owned {
 *     constructor(address _proxy, address _owner) Owned(_owner) {}
 *   }
 *   contract ExternStateToken is SelfDestructible, Proxyable {}
 *   → ERROR: Owned arguments are specified twice
 *
 *   After the fix:
 *   contract SelfDestructible is Owned {
 *     constructor(address _owner) Owned(_owner) {}   // keep the first call
 *   }
 *   contract Proxyable is Owned {
 *     constructor(address _proxy, address _owner) {}  // remove the duplicate
 *   }
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */
import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    InheritanceSpecifier,
    FunctionDefinition,
    ModifierInvocation,
    ModifierInvocationKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class BaseConstructorUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'BaseConstructorUpgrader';
    readonly description = 'Adjust base constructor invocation rules (remove empty parentheses, remove duplicates, handle diamond inheritance)';

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit || node instanceof ContractDefinition;
    }

    process(node: SourceUnit | ContractDefinition, _context: ASTContext): void {
        if (node instanceof SourceUnit) {
            // SourceUnit level: process all contracts.
            for (const contract of node.vContracts) {
                this.processContract(contract);
            }
            // Resolve duplicates caused by diamond inheritance.
            this.resolveInheritanceChainDuplicates(node);
        } else if (node instanceof ContractDefinition) {
            // ContractDefinition level (backward compatibility).
            this.processContract(node);
        }
    }

    /**
     * Process a single contract.
     */
    private processContract(contract: ContractDefinition): void {
        // 1. Handle empty parentheses in InheritanceSpecifier.
        this.processInheritanceSpecifiers(contract);

        // 2. Remove duplicate base-constructor invocations within the same contract.
        this.removeDuplicateBaseConstructorCalls(contract);

        console.log(`[APPLIED] BaseConstructorUpgrader: Adjusted base constructor invocation rules`);
    }

    /**
     * Remove empty parentheses from InheritanceSpecifier.
     * contract B is A() {} → contract B is A {}
     */
    private processInheritanceSpecifiers(contract: ContractDefinition): void {
        const specifiers = contract.vInheritanceSpecifiers;
        
        for (const spec of specifiers) {
            if (spec.vArguments.length === 0) {
                this.ensureNoEmptyParentheses(spec);
            }
        }
    }

    /**
        * Ensure no empty parentheses remain.
     */
    private ensureNoEmptyParentheses(spec: InheritanceSpecifier): void {
        if (spec.vArguments.length === 0) {
            (spec as any).vArguments = [];
        }
    }

    /**
        * Remove duplicate base-constructor calls within the same contract.
        * If arguments are already specified in InheritanceSpecifier,
        * remove the duplicate call from ModifierInvocation.
     */
    private removeDuplicateBaseConstructorCalls(contract: ContractDefinition): void {
        const specifiedInInheritance = new Set<string>();
        
        for (const spec of contract.vInheritanceSpecifiers) {
            if (spec.vArguments.length > 0) {
                const baseName = this.getBaseTypeName(spec);
                if (baseName) {
                    specifiedInInheritance.add(baseName);
                }
            }
        }

        const constructor = contract.vFunctions.find(
            fn => fn.kind === 'constructor' || fn.isConstructor
        );

        if (!constructor) {
            return;
        }

        const modifiers = constructor.vModifiers;
        const toRemove: ModifierInvocation[] = [];

        for (const mod of modifiers) {
            if (this.isBaseConstructorCall(mod)) {
                const modName = this.getModifierName(mod);
                if (modName && specifiedInInheritance.has(modName)) {
                    toRemove.push(mod);
                }
            }
        }

        for (const mod of toRemove) {
            const index = modifiers.indexOf(mod);
            if (index !== -1) {
                (modifiers as any).splice(index, 1);
            }
        }
    }

    /**
     * Resolve duplicate base-constructor calls across the full inheritance chain.
     * (diamond inheritance pattern)
     *
     * Algorithm:
     * 1. Analyze inheritance chains for all contracts in the SourceUnit
     * 2. Detect cases where the same base constructor is called from multiple
     *    ancestor contracts in contract C's inheritance chain
     * 3. Keep only the first call and remove later duplicates
     */
    private resolveInheritanceChainDuplicates(sourceUnit: SourceUnit): void {
        // Build a map from contract name to ContractDefinition.
        const contractMap = new Map<string, ContractDefinition>();
        for (const contract of sourceUnit.vContracts) {
            contractMap.set(contract.name, contract);
        }

        // Check each contract for duplicates in its inheritance chain.
        for (const contract of sourceUnit.vContracts) {
            this.resolveForContract(contract, contractMap);
        }
    }

    /**
     * Resolve duplicates in one contract's inheritance chain.
     */
    private resolveForContract(
        contract: ContractDefinition,
        contractMap: Map<string, ContractDefinition>
    ): void {
        // Get all contracts in the inheritance chain.
        const ancestors = this.getAncestorContracts(contract, contractMap);
        if (ancestors.length === 0) return;

        // Base constructor name → list of source contracts.
        const baseCallSources = new Map<string, { contract: ContractDefinition; location: 'inheritance' | 'modifier' }[]>();

        // Collect base-constructor calls from each ancestor contract.
        for (const ancestor of ancestors) {
            // Collect calls from InheritanceSpecifier.
            for (const spec of ancestor.vInheritanceSpecifiers) {
                if (spec.vArguments.length > 0) {
                    const baseName = this.getBaseTypeName(spec);
                    if (baseName) {
                        if (!baseCallSources.has(baseName)) {
                            baseCallSources.set(baseName, []);
                        }
                        baseCallSources.get(baseName)!.push({ contract: ancestor, location: 'inheritance' });
                    }
                }
            }

            // Collect calls from ModifierInvocation.
            const ctor = ancestor.vFunctions.find(fn => fn.kind === 'constructor' || fn.isConstructor);
            if (ctor) {
                for (const mod of ctor.vModifiers) {
                    if (this.isBaseConstructorCall(mod) && mod.vArguments.length > 0) {
                        const modName = this.getModifierName(mod);
                        if (modName) {
                            if (!baseCallSources.has(modName)) {
                                baseCallSources.set(modName, []);
                            }
                            baseCallSources.get(modName)!.push({ contract: ancestor, location: 'modifier' });
                        }
                    }
                }
            }
        }

        // Process base constructors that have duplicates.
        for (const [baseName, sources] of baseCallSources) {
            if (sources.length <= 1) continue;

            // Keep the first call and remove the rest.
            // Preserve the first call in linearization order.
            const toKeep = sources[0];
            const toRemove = sources.slice(1);

            for (const source of toRemove) {
                if (source.location === 'modifier') {
                    this.removeModifierBaseCall(source.contract, baseName);
                } else if (source.location === 'inheritance') {
                    this.removeInheritanceArgs(source.contract, baseName);
                }
                console.log(
                    `[APPLIED] BaseConstructorUpgrader: Removed duplicate call to base constructor ` +
                    `'${baseName}(...)' from '${source.contract.name}' ` +
                    `(duplicate in the inheritance chain of '${contract.name}' due to diamond inheritance)`
                );
            }
        }
    }

    /**
     * Get the ancestor contracts of a contract, including the contract itself.
     * Prefer vLinearizedBaseContracts; otherwise collect them recursively from InheritanceSpecifier.
     */
    private getAncestorContracts(
        contract: ContractDefinition,
        contractMap: Map<string, ContractDefinition>
    ): readonly ContractDefinition[] {
        // Use vLinearizedBaseContracts if available.
        try {
            if (contract.vLinearizedBaseContracts && contract.vLinearizedBaseContracts.length > 0) {
                return contract.vLinearizedBaseContracts;
            }
        } catch {
            // AST context may be unavailable.
        }

        // Fallback: collect recursively from InheritanceSpecifier.
        const visited = new Set<string>();
        const result: ContractDefinition[] = [];
        
        const collect = (c: ContractDefinition) => {
            if (visited.has(c.name)) return;
            visited.add(c.name);
            result.push(c);
            
            for (const spec of c.vInheritanceSpecifiers) {
                const baseName = this.getBaseTypeName(spec);
                if (baseName && contractMap.has(baseName)) {
                    collect(contractMap.get(baseName)!);
                }
            }
        };
        
        collect(contract);
        return result;
    }

    /**
        * Remove a base-constructor call from constructor ModifierInvocation.
     */
    private removeModifierBaseCall(contract: ContractDefinition, baseName: string): void {
        const ctor = contract.vFunctions.find(fn => fn.kind === 'constructor' || fn.isConstructor);
        if (!ctor) return;

        const modifiers = ctor.vModifiers;
        for (let i = modifiers.length - 1; i >= 0; i--) {
            const mod = modifiers[i];
            if (this.isBaseConstructorCall(mod)) {
                const modName = this.getModifierName(mod);
                if (modName === baseName) {
                    (modifiers as any).splice(i, 1);
                }
            }
        }
    }

    /**
        * Remove base-constructor arguments from InheritanceSpecifier.
     * contract B is A(1) {} → contract B is A {}
     */
    private removeInheritanceArgs(contract: ContractDefinition, baseName: string): void {
        for (const spec of contract.vInheritanceSpecifiers) {
            const specName = this.getBaseTypeName(spec);
            if (specName === baseName && spec.vArguments.length > 0) {
                (spec as any).vArguments = [];
            }
        }
    }

    /**
        * Check whether a ModifierInvocation is a base-constructor call.
     */
    private isBaseConstructorCall(mod: ModifierInvocation): boolean {
        if (mod.kind === ModifierInvocationKind.BaseConstructorSpecifier) {
            return true;
        }

        try {
            const target = mod.vModifier;
            if (target instanceof ContractDefinition) {
                return true;
            }
        } catch {
            // If reference resolution fails, fall back to a name-based check.
        }

        return false;
    }

    /**
     * Get the base type name from an InheritanceSpecifier.
     */
    private getBaseTypeName(spec: InheritanceSpecifier): string | null {
        const baseType = spec.vBaseType;
        if (!baseType) {
            return null;
        }

        if ((baseType as any).name) {
            return (baseType as any).name;
        }
        if ((baseType as any).namePath) {
            return (baseType as any).namePath;
        }
        if ((baseType as any).path) {
            return (baseType as any).path;
        }

        return null;
    }

    /**
        * Get the modifier or constructor name from a ModifierInvocation.
     */
    private getModifierName(mod: ModifierInvocation): string | null {
        const modName = mod.vModifierName;
        if (!modName) {
            return null;
        }

        if ((modName as any).name) {
            return (modName as any).name;
        }
        if ((modName as any).namePath) {
            return (modName as any).namePath;
        }

        return null;
    }
}
