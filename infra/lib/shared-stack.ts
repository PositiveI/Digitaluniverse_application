import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ses from 'aws-cdk-lib/aws-ses';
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
  /** Domain of the SES identity the shop sends from (AD-20). */
  readonly mailDomain: string;
}

/** Account-wide resources of the project: GitHub OIDC login, the cost alarm and the SES domain identity. */
export class SharedStack extends Stack {
  readonly deployRole: iam.Role;
  readonly mailIdentity: ses.EmailIdentity;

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

    // AD-20: SES domain identity with Easy DKIM (RSA 2048), no MAIL FROM domain. The operator adds only
    // the three DKIM CNAMEs at Hoststar; apex, MX, SPF and DMARC stay unchanged. One per account and
    // region, so it lives here; the API stacks reference it by name only (no stack dependency).
    this.mailIdentity = new ses.EmailIdentity(this, 'MailIdentity', {
      identity: ses.Identity.domain(props.mailDomain),
      dkimSigning: true,
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
    });
    this.mailIdentity.dkimRecords.forEach((record, i) => {
      new CfnOutput(this, `DkimRecord${i + 1}Name`, { value: record.name, description: `DKIM CNAME ${i + 1}: host (set at Hoststar)` });
      new CfnOutput(this, `DkimRecord${i + 1}Value`, { value: record.value, description: `DKIM CNAME ${i + 1}: target` });
    });

    new CfnOutput(this, 'DeployRoleArn', { value: this.deployRole.roleArn });
  }
}
