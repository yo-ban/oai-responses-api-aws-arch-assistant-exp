// packages/schema/test/templateSchema.test.ts
// Ensures CloudFormation template validation catches malformed YAML before state updates occur.
import { describe, expect, it } from 'vitest';
import { cloudFormationTemplateSchema, cloudFormationTemplateFileSchema } from '../src/index.js';

const baseTemplate = `
AWSTemplateFormatVersion: "2010-09-09"
Description: Sample template
Resources:
  Bucket:
    Type: AWS::S3::Bucket
`;

describe('cloudFormationTemplateSchema', () => {
  it('accepts well-formed CloudFormation YAML', () => {
    const parsed = cloudFormationTemplateSchema.parse({
      templateYaml: baseTemplate,
      resourceCount: 1,
      warnings: []
    });
    expect(parsed.templateYaml).toContain('AWS::S3::Bucket');
  });

  it('rejects YAML syntax errors', () => {
    const malformed = 'Resources:\n  Bucket: [Type: AWS::S3::Bucket';
    expect(() =>
      cloudFormationTemplateSchema.parse({ templateYaml: malformed, resourceCount: 0, warnings: [] })
    ).toThrow(/YAML/);
  });

  it('enforces mapping structure for Resources', () => {
    const invalidResources = `
AWSTemplateFormatVersion: "2010-09-09"
Resources: []
`;
    expect(() =>
      cloudFormationTemplateSchema.parse({ templateYaml: invalidResources, resourceCount: 0, warnings: [] })
    ).toThrow(/Resources/);
  });

  it('accepts templates that rely on CloudFormation intrinsic short forms', () => {
    const withIntrinsics = `
AWSTemplateFormatVersion: "2010-09-09"
Description: Intrinsic function smoke test
Parameters:
  Environment:
    Type: String
Conditions:
  IsProd: !Equals [!Ref Environment, "prod"]
Resources:
  NotificationsTopic:
    Type: AWS::SNS::Topic
    Properties:
      DisplayName: !Sub "notifications-\${Environment}"
      KmsMasterKeyId: !ImportValue shared-kms-key
      Tags:
        - Key: Environment
          Value: !Ref Environment
  TopicPolicy:
    Type: AWS::SNS::TopicPolicy
    Properties:
      PolicyDocument:
        Statement:
          - Action: sns:Publish
            Effect: Allow
            Principal:
              AWS: !Sub arn:aws:iam::\${AWS::AccountId}:root
            Resource: !GetAtt [NotificationsTopic, TopicArn]
      Topics:
        - !Ref NotificationsTopic
Outputs:
  TopicArn:
    Condition: !Condition IsProd
    Value: !GetAtt NotificationsTopic.TopicArn
`;
    expect(() =>
      cloudFormationTemplateSchema.parse({ templateYaml: withIntrinsics, resourceCount: 2, warnings: [] })
    ).not.toThrow();
  });

  it('wraps named templates for session storage', () => {
    const entry = cloudFormationTemplateFileSchema.parse({
      name: 'network.yaml',
      template: {
        templateYaml: baseTemplate,
        resourceCount: 1,
        warnings: []
      },
      updatedAt: new Date().toISOString()
    });
    expect(entry.name).toBe('network.yaml');
    expect(entry.template.resourceCount).toBe(1);
  });
});
