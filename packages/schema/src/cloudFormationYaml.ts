// packages/schema/src/cloudFormationYaml.ts
// Provides CloudFormation-aware YAML helpers so intrinsic function short forms parse without errors.

import type { CollectionTag, ScalarTag } from 'yaml';
import {
  Alias,
  Pair,
  Scalar,
  YAMLMap,
  YAMLSeq,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq
} from 'yaml';

/**
 * Recursively converts YAML AST nodes into plain JavaScript values that are safe to embed
 * inside validation results. This keeps intrinsic function return values serialisable
 * without depending on CloudFormation-specific evaluation.
 */
const toPlainJs = (node: unknown): unknown => {
  if (isScalar(node)) {
    return (node as Scalar).value;
  }

  if (isSeq(node)) {
    return (node as YAMLSeq).items.map((item) => toPlainJs(item));
  }

  if (isMap(node)) {
    const result: Record<string, unknown> = {};
    for (const entry of (node as YAMLMap).items) {
      if (!isPair(entry)) {
        continue;
      }
      const pair = entry as Pair;
      const key = toPlainJs(pair.key);
      const value = toPlainJs(pair.value);
      if (key !== undefined && key !== null) {
        result[String(key)] = value;
      }
    }
    return result;
  }

  if (isAlias(node)) {
    return { Alias: (node as Alias).source };
  }

  return node;
};

/**
 * Creates a scalar-based intrinsic definition (e.g. !Ref, !Sub when expressed as strings).
 */
const createScalarIntrinsic = (tag: string, intrinsic: string): ScalarTag => ({
  tag,
  resolve(value: string) {
    return { [intrinsic]: value } as Record<string, unknown>;
  }
});

/**
 * Creates a sequence-based intrinsic definition (e.g. !Join, !Sub when expressed as arrays).
 */
const createSequenceIntrinsic = (tag: string, intrinsic: string): CollectionTag => ({
  tag,
  collection: 'seq',
  resolve(value) {
    return { [intrinsic]: toPlainJs(value) } as Record<string, unknown>;
  }
});

/**
 * Creates a mapping-based intrinsic definition for functions that accept keyed arguments.
 */
const createMappingIntrinsic = (tag: string, intrinsic: string): CollectionTag => ({
  tag,
  collection: 'map',
  resolve(value) {
    return { [intrinsic]: toPlainJs(value) } as Record<string, unknown>;
  }
});

/**
 * Additional tag definitions that extend the YAML parser with CloudFormation intrinsic
 * function shortcuts. These tags prevent syntax errors when templates use short-form
 * notation such as `!Ref` or `!Sub`.
 */
export const cloudFormationIntrinsicTags: Array<ScalarTag | CollectionTag> = [
  createScalarIntrinsic('!Ref', 'Ref'),
  createScalarIntrinsic('!Sub', 'Fn::Sub'),
  createSequenceIntrinsic('!Sub', 'Fn::Sub'),
  createSequenceIntrinsic('!Join', 'Fn::Join'),
  createScalarIntrinsic('!Join', 'Fn::Join'),
  createSequenceIntrinsic('!FindInMap', 'Fn::FindInMap'),
  createScalarIntrinsic('!FindInMap', 'Fn::FindInMap'),
  createScalarIntrinsic('!GetAtt', 'Fn::GetAtt'),
  createSequenceIntrinsic('!GetAtt', 'Fn::GetAtt'),
  createScalarIntrinsic('!Base64', 'Fn::Base64'),
  createMappingIntrinsic('!Base64', 'Fn::Base64'),
  createScalarIntrinsic('!GetAZs', 'Fn::GetAZs'),
  createScalarIntrinsic('!Select', 'Fn::Select'),
  createSequenceIntrinsic('!Select', 'Fn::Select'),
  createSequenceIntrinsic('!Split', 'Fn::Split'),
  createScalarIntrinsic('!Split', 'Fn::Split'),
  createScalarIntrinsic('!ImportValue', 'Fn::ImportValue'),
  createSequenceIntrinsic('!ImportValue', 'Fn::ImportValue'),
  createScalarIntrinsic('!Condition', 'Fn::Condition'),
  createScalarIntrinsic('!Equals', 'Fn::Equals'),
  createSequenceIntrinsic('!Equals', 'Fn::Equals'),
  createSequenceIntrinsic('!And', 'Fn::And'),
  createScalarIntrinsic('!And', 'Fn::And'),
  createSequenceIntrinsic('!If', 'Fn::If'),
  createScalarIntrinsic('!If', 'Fn::If'),
  createSequenceIntrinsic('!Not', 'Fn::Not'),
  createScalarIntrinsic('!Not', 'Fn::Not'),
  createSequenceIntrinsic('!Or', 'Fn::Or'),
  createScalarIntrinsic('!Or', 'Fn::Or'),
  createSequenceIntrinsic('!Cidr', 'Fn::Cidr'),
  createScalarIntrinsic('!Cidr', 'Fn::Cidr')
];

/** CloudFormation-specific YAML parse options reused across validators. */
export const cloudFormationParseOptions = {
  customTags: cloudFormationIntrinsicTags
} as const;
