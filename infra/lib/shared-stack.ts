import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

export interface SharedStackProps extends StackProps {
  /** GitHub repository "owner/name" allowed to deploy. */
  readonly githubRepo: string;
  /**
   * Git refs allowed to deploy, IAM StringLike patterns (E01-REQ-12: refs/heads/main goes to test;
   * E01-REQ-13: release tags refs/tags/v* go to prod). The workflow decides which stacks.
   */
  readonly githubRefs: readonly string[];
  /** CDK bootstrap qualifier; the deploy role may only assume the cdk-<qualifier>-* roles. */
  readonly bootstrapQualifier: string;
  /** Monthly cost budget in USD (AD-13). */
  readonly budgetUsd: number;
  /** Recipient of the budget alarm. */
  readonly budgetEmail: string;
}

/** Account-wide resources of the project: GitHub OIDC login and the cost alarm. */
export class SharedStack extends Stack {
  readonly deployRole: iam.Role;

  constructor(scope: Construct, id: string, props: SharedStackProps) {
    super(scope, id, props);

    // E01-REQ-17: GitHub signs in via OIDC, no stored AWS keys.
    const provider = new iam.OidcProviderNative(this, 'GithubOidcProvider', {
      url: 'https://token.actions.githubusercontent.com',
      clientIds: ['sts.amazonaws.com'],
    });

    this.deployRole = new iam.Role(this, 'GithubDeployRole', {
      roleName: 'du-github-deploy',
      description: `GitHub Actions deploy of ${props.githubRepo} (${props.githubRefs.join(', ')} only)`,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
        },
        // StringLike for the tag pattern; the repository part stays literal (immutable owner@id/repo@id).
        StringLike: {
          'token.actions.githubusercontent.com:sub': props.githubRefs.map((ref) => `repo:${props.githubRepo}:ref:${ref}`),
        },
      }),
    });
    // Only the CDK bootstrap roles of this project. Their own policies limit CloudFormation
    // to du-* stacks (infra/bootstrap/bootstrap-template.yaml).
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AssumeProjectCdkRoles',
        actions: ['sts:AssumeRole'],
        resources: [`arn:${this.partition}:iam::${this.account}:role/cdk-${props.bootstrapQualifier}-*`],
      }),
    );

    // E01-REQ-16 / AD-13: e-mail when the monthly cost reaches the limit (actual or forecast).
    const subscribers = [{ subscriptionType: 'EMAIL', address: props.budgetEmail }];
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      // CfnBudget is not reached by Tags.of(); tag it explicitly (AD-11).
      resourceTags: Object.entries(this.tags.tagValues()).map(([key, value]) => ({ key, value })),
      budget: {
        budgetName: 'du-monthly-cost',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.budgetUsd, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers,
        },
        {
          notification: {
            notificationType: 'FORECASTED',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers,
        },
      ],
    });

    new CfnOutput(this, 'DeployRoleArn', { value: this.deployRole.roleArn });
  }
}
