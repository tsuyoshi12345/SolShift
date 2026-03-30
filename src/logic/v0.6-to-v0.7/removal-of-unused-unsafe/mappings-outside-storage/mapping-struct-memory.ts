/**
 * MappingStructMemoryUpgrader
 * 
 * v0.6 -> v0.7: handle memory restrictions for structs containing mappings
 * 
 * Starting with Solidity 0.7.0, structs and arrays that contain mappings may
 * only be used in storage. Using them in memory causes a compilation error.
 * 
 * Conversion algorithm:
 * 1. Define a shadow struct by removing mapping members from the original struct
 * 2. Create a helper copy function that repacks data from storage into memory
 * 3. Replace function parameter and return types with the shadow struct type
 * 
 * Example:
 *   // Before
 *   struct User {
 *       uint id;
 *       mapping(address => uint) balances;
 *       string name;
 *   }
 *   function getUser(uint _id) public view returns (User memory) { ... }
 *   
 *   // After
 *   struct User {
 *       uint id;
 *       mapping(address => uint) balances;
 *       string name;
 *   }
 *   struct UserMem {  // shadow struct with mappings removed
 *       uint id;
 *       string name;
 *   }
 *   function _toUserMem(User storage _user) internal view returns (UserMem memory) {
 *       return UserMem({ id: _user.id, name: _user.name });
 *   }
 *   function getUser(uint _id) public view returns (UserMem memory) { ... }
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    StructDefinition,
    VariableDeclaration,
    FunctionDefinition,
    Mapping,
    UserDefinedTypeName,
    DataLocation
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Information about a shadow struct.
 */
export interface ShadowStructInfo {
    /** Original struct name. */
    originalName: string;
    /** Shadow struct name, for example UserMem. */
    shadowName: string;
    /** Members with mappings removed. */
    nonMappingMembers: StructMemberInfo[];
    /** Mapping members, kept for reference. */
    mappingMembers: StructMemberInfo[];
}

/**
 * Information about a struct member.
 */
export interface StructMemberInfo {
    name: string;
    typeName: string;
    isMapping: boolean;
}

/**
 * Information about function signature changes.
 */
export interface SignatureChange {
    functionName: string;
    parameterChanges: { index: number; oldType: string; newType: string }[];
    returnTypeChanges: { index: number; oldType: string; newType: string }[];
}

export class MappingStructMemoryUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'MappingStructMemoryUpgrader';
    readonly description = 'Convert memory usage of structs containing mappings to shadow structs';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    // Analysis results
    private structsWithMapping: Map<string, ShadowStructInfo> = new Map();
    private signatureChanges: SignatureChange[] = [];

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
        this.structsWithMapping.clear();
        this.signatureChanges = [];

          // Phase 1: identify structs that contain mappings.
        this.analyzeStructs(sourceUnit);

          // Phase 2: identify usages in memory.
        this.analyzeMemoryUsage(sourceUnit);
    }

    /**
      * Analyze structs and find the ones that contain mappings.
     */
    private analyzeStructs(sourceUnit: SourceUnit): void {
        const allNodes = sourceUnit.getChildrenBySelector(() => true);

        for (const node of allNodes) {
            if (node instanceof StructDefinition) {
                const mappingMembers: StructMemberInfo[] = [];
                const nonMappingMembers: StructMemberInfo[] = [];

                for (const member of node.vMembers) {
                    const memberInfo = this.extractMemberInfo(member);
                    if (memberInfo.isMapping) {
                        mappingMembers.push(memberInfo);
                    } else {
                        nonMappingMembers.push(memberInfo);
                    }
                }

                if (mappingMembers.length > 0) {
                    const shadowName = this.generateShadowStructName(node.name);
                    this.structsWithMapping.set(node.name, {
                        originalName: node.name,
                        shadowName,
                        nonMappingMembers,
                        mappingMembers
                    });
                }
            }
        }
    }

    /**
     * Analyze usage sites in memory.
     */
    private analyzeMemoryUsage(sourceUnit: SourceUnit): void {
        const allNodes = sourceUnit.getChildrenBySelector(() => true);

        for (const node of allNodes) {
            if (node instanceof FunctionDefinition) {
                this.analyzeFunctionSignature(node);
            }
        }
    }

    /**
     * Analyze a function signature.
     */
    private analyzeFunctionSignature(func: FunctionDefinition): void {
        const changes: SignatureChange = {
            functionName: func.name,
            parameterChanges: [],
            returnTypeChanges: []
        };

        // Check parameters.
        func.vParameters.vParameters.forEach((param, index) => {
            if (param.storageLocation === DataLocation.Memory) {
                const structName = this.getStructTypeName(param);
                if (structName && this.structsWithMapping.has(structName)) {
                    const shadowInfo = this.structsWithMapping.get(structName)!;
                    changes.parameterChanges.push({
                        index,
                        oldType: `${structName} memory`,
                        newType: `${shadowInfo.shadowName} memory`
                    });
                }
            }
        });

        // Check return values.
        func.vReturnParameters.vParameters.forEach((ret, index) => {
            if (ret.storageLocation === DataLocation.Memory) {
                const structName = this.getStructTypeName(ret);
                if (structName && this.structsWithMapping.has(structName)) {
                    const shadowInfo = this.structsWithMapping.get(structName)!;
                    changes.returnTypeChanges.push({
                        index,
                        oldType: `${structName} memory`,
                        newType: `${shadowInfo.shadowName} memory`
                    });
                }
            }
        });

        if (changes.parameterChanges.length > 0 || changes.returnTypeChanges.length > 0) {
            this.signatureChanges.push(changes);
        }
    }

    /**
     * Get the struct type name from a variable declaration.
     */
    private getStructTypeName(variable: VariableDeclaration): string | null {
        const typeName = variable.vType;
        if (typeName instanceof UserDefinedTypeName) {
            // Extract the struct name from the fully qualified type name.
            const fullName = typeName.typeString;
            const match = fullName.match(/struct\s+(?:\w+\.)?(\w+)/);
            return match ? match[1] : null;
        }
        return null;
    }

    /**
     * Extract member information.
     */
    private extractMemberInfo(member: VariableDeclaration): StructMemberInfo {
        const typeName = member.vType;
        const isMapping = typeName instanceof Mapping;
        
        return {
            name: member.name,
            typeName: member.typeString,
            isMapping
        };
    }

    /**
     * Generate the name of the shadow struct.
     */
    generateShadowStructName(originalName: string): string {
        return `${originalName}Mem`;
    }

    /**
     * Generate the definition code for the shadow struct.
     */
    generateShadowStructDefinition(info: ShadowStructInfo): string {
        const members = info.nonMappingMembers
            .map(m => `        ${m.typeName} ${m.name};`)
            .join('\n');
        
        return `    /// @dev Memory-safe version of ${info.originalName} (without mappings)
    struct ${info.shadowName} {
${members}
    }`;
    }

    /**
     * Generate the copy function code.
     */
    generateCopyFunction(info: ShadowStructInfo): string {
        const memberAssignments = info.nonMappingMembers
            .map(m => `${m.name}: _source.${m.name}`)
            .join(', ');
        
        return `    /// @dev Converts ${info.originalName} storage to ${info.shadowName} memory
    function _to${info.shadowName}(${info.originalName} storage _source) internal view returns (${info.shadowName} memory) {
        return ${info.shadowName}({ ${memberAssignments} });
    }`;
    }

    /**
     * Get the analysis result.
     */
    getAnalysisResult(): {
        structsWithMapping: Map<string, ShadowStructInfo>;
        signatureChanges: SignatureChange[];
    } {
        return {
            structsWithMapping: this.structsWithMapping,
            signatureChanges: this.signatureChanges
        };
    }

    /**
     * Check whether a struct contains mappings.
     */
    static hasMapping(structDef: StructDefinition): boolean {
        for (const member of structDef.vMembers) {
            if (member.vType instanceof Mapping) {
                return true;
            }
        }
        return false;
    }

    /**
     * Extract mapping members from a struct.
     */
    static extractMappingMembers(structDef: StructDefinition): VariableDeclaration[] {
        return structDef.vMembers.filter(m => m.vType instanceof Mapping);
    }

    /**
     * Extract non-mapping members from a struct.
     */
    static extractNonMappingMembers(structDef: StructDefinition): VariableDeclaration[] {
        return structDef.vMembers.filter(m => !(m.vType instanceof Mapping));
    }
}

/**
 * Utility function to generate a shadow struct definition.
 */
export function generateShadowStruct(
    originalName: string,
    members: { name: string; typeName: string; isMapping: boolean }[]
): string {
    const upgrader = new MappingStructMemoryUpgrader();
    const nonMappingMembers = members.filter(m => !m.isMapping);
    const mappingMembers = members.filter(m => m.isMapping);
    
    const info: ShadowStructInfo = {
        originalName,
        shadowName: upgrader.generateShadowStructName(originalName),
        nonMappingMembers,
        mappingMembers
    };
    
    return upgrader.generateShadowStructDefinition(info);
}

/**
 * Utility function to generate a copy function.
 */
export function generateCopyFunction(
    originalName: string,
    members: { name: string; typeName: string; isMapping: boolean }[]
): string {
    const upgrader = new MappingStructMemoryUpgrader();
    const nonMappingMembers = members.filter(m => !m.isMapping);
    const mappingMembers = members.filter(m => m.isMapping);
    
    const info: ShadowStructInfo = {
        originalName,
        shadowName: upgrader.generateShadowStructName(originalName),
        nonMappingMembers,
        mappingMembers
    };
    
    return upgrader.generateCopyFunction(info);
}

/**
 * Generate the full conversion code: shadow struct plus copy function.
 */
export function generateFullConversion(
    originalName: string,
    members: { name: string; typeName: string; isMapping: boolean }[]
): { shadowStruct: string; copyFunction: string; shadowName: string } {
    const upgrader = new MappingStructMemoryUpgrader();
    const nonMappingMembers = members.filter(m => !m.isMapping);
    const mappingMembers = members.filter(m => m.isMapping);
    
    const info: ShadowStructInfo = {
        originalName,
        shadowName: upgrader.generateShadowStructName(originalName),
        nonMappingMembers,
        mappingMembers
    };
    
    return {
        shadowStruct: upgrader.generateShadowStructDefinition(info),
        copyFunction: upgrader.generateCopyFunction(info),
        shadowName: info.shadowName
    };
}
