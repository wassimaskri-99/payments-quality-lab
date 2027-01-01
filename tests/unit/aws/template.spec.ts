import { runInNewContext } from 'node:vm';
import { expect, test } from '@playwright/test';
import { resources, templateOf, textOf } from './cloudformation';

const template = templateOf('template.yml');
const only = (name: string) => template.Resources[name]!.Properties;

interface Rule {
  readonly CidrIp?: string;
  readonly CidrIpv6?: string;
  readonly SourceSecurityGroupId?: unknown;
  readonly SourcePrefixListId?: unknown;
}

test.describe('AWS: what is closed', () => {
  test('no door is open to an address, only to a security group', () => {
    const inline = Object.values(resources(template, 'AWS::EC2::SecurityGroup')).flatMap(
      ({ Properties }) => (Properties['SecurityGroupIngress'] ?? []) as Rule[],
    );
    const apart = Object.values(resources(template, 'AWS::EC2::SecurityGroupIngress')).map(r => r.Properties as Rule);
    const rules = [...inline, ...apart];
    expect(rules).toHaveLength(2);
    for (const { CidrIp, CidrIpv6, SourcePrefixListId, SourceSecurityGroupId } of rules) {
      expect([CidrIp, CidrIpv6, SourcePrefixListId]).toEqual([undefined, undefined, undefined]);
      expect(SourceSecurityGroupId).toBeDefined();
    }
  });

  test('the instance only listens to the VPC origin, on its port', () => {
    const port = (only('VpcOrigin')['VpcOriginEndpointConfig'] as { HTTPPort: number }).HTTPPort;
    expect(only('AppFromCloudFront')).toMatchObject({
      FromPort: port,
      ToPort: port,
      SourceSecurityGroupId: { Ref: 'CloudFrontSecurityGroupId' },
    });
    expect(textOf('gateway.mjs')).toContain(`process.env.PORT ?? ${port}`);
  });

  test('no SSH key, IMDSv2 required and out of reach of the containers', () => {
    expect(JSON.stringify(template)).not.toContain('KeyName');
    expect(only('Template')['LaunchTemplateData']).toMatchObject({
      MetadataOptions: { HttpTokens: 'required', HttpPutResponseHopLimit: 1 },
    });
  });

  test('the database: private, encrypted, TLS only, and only the instance gets in', () => {
    expect(only('Database')).toMatchObject({ PubliclyAccessible: false, StorageEncrypted: true });
    expect(only('DatabaseParameters')['Parameters']).toEqual({ 'rds.force_ssl': '1', log_error_verbosity: 'terse' });
    expect(only('DatabaseSecurityGroup')['SecurityGroupIngress']).toEqual([
      { IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, SourceSecurityGroupId: { Ref: 'AppSecurityGroup' } },
    ]);
    const routed = Object.values(resources(template, 'AWS::EC2::SubnetRouteTableAssociation'));
    expect(routed.map(({ Properties }) => Properties['SubnetId'])).toEqual([{ Ref: 'AppSubnet' }]);
  });

  test('disk encrypted, bucket closed to the public', () => {
    expect(only('Instance')['BlockDeviceMappings']).toMatchObject([{ Ebs: { Encrypted: true } }]);
    const block = only('WebBucket')['PublicAccessBlockConfiguration'] as Record<string, boolean>;
    expect(Object.values(block)).toEqual([true, true, true, true]);
  });

  test('no secret: the only password is the name of a SecureString', () => {
    expect(only('Database')['MasterUserPassword']).toEqual({
      Sub: '{{resolve:ssm-secure:/${AWS::StackName}/db-master-password}}',
    });
    const mentions = textOf('template.yml').match(/^.*(password|secret).*:.*$/gim) ?? [];
    expect(mentions.filter(line => !line.trim().startsWith('#'))).toHaveLength(1);
    expect(JSON.stringify(template.Outputs)).not.toMatch(/password|secret/i);
  });
});

test.describe('AWS: what GitHub can do', () => {
  const statements = (role: string) =>
    (
      only(role)['Policies'] as {
        PolicyDocument: { Statement: { Action: string | string[]; Resource: unknown }[] };
      }[]
    ).flatMap(({ PolicyDocument }) => PolicyDocument.Statement);

  test('only the environment `aws` of this repository gets the role', () => {
    const { Statement } = only('GitHubRole')['AssumeRolePolicyDocument'] as {
      Statement: { Condition: Record<string, Record<string, unknown>> }[];
    };
    expect(Statement.map(({ Condition }) => Condition)).toEqual([
      {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': [
            { Sub: 'repo:${GitHubRepository}:environment:aws' },
            { Sub: 'repo:${GitHubImmutableRepository}:environment:aws' },
          ],
        },
      },
    ]);
  });

  test('on everything: reading only. No action with a star', () => {
    const everywhere = statements('GitHubRole').filter(({ Resource }) => Resource === '*');
    const actions = everywhere.flatMap(({ Action }) => Action);
    expect(actions.filter(action => !/:(Get|Describe)/.test(action))).toEqual([]);
    for (const role of ['GitHubRole', 'InstanceRole', 'SchedulerRole'])
      expect(
        statements(role)
          .flatMap(({ Action }) => Action)
          .filter(action => action.includes('*')),
      ).toEqual([]);
  });

  test('on the instance: one document, with a commit and nothing else', () => {
    const content = only('DeployDocument')['Content'] as { parameters: { Version: { allowedPattern: string } } };
    const allowed = new RegExp(content.parameters.Version.allowedPattern);
    expect(allowed.test('a'.repeat(40))).toBe(true);
    for (const attack of ['latest', `${'a'.repeat(40)}; id`, `${'a'.repeat(40)}\nid`, '$(id)'])
      expect(allowed.test(attack)).toBe(false);
    expect(JSON.stringify(statements('GitHubRole'))).not.toContain('AWS-RunShellScript');
  });
});

test.describe('AWS: what is paid', () => {
  test('nothing that costs much or leaves the Free plan', () => {
    const types = Object.values(template.Resources).map(({ Type }) => Type);
    const dear = /NatGateway|LoadBalanc|SecretsManager|VPCEndpoint|Organizations|KMS::Key|::EIP|DBCluster|WAF|Logs/;
    expect(types.filter(type => dear.test(type))).toEqual([]);
    expect(only('Database')).toMatchObject({
      DBInstanceClass: 'db.t4g.micro',
      MultiAZ: false,
      EnablePerformanceInsights: false,
      EngineLifecycleSupport: 'open-source-rds-extended-support-disabled',
    });
    expect(only('Instance')['CreditSpecification']).toEqual({ CPUCredits: 'standard' });
  });

  test('the instance and the database start from Monday to Friday and stop every day, hour of Tunis', () => {
    const schedules = Object.values(resources(template, 'AWS::Scheduler::Schedule')).map(({ Properties }) => ({
      when: (Properties['ScheduleExpression'] as { Sub: string }).Sub,
      zone: Properties['ScheduleExpressionTimezone'],
      what: (Properties['Target'] as { Arn: string }).Arn.replace('arn:aws:scheduler:::aws-sdk:', ''),
    }));
    const zone = 'Africa/Tunis';
    expect(schedules).toEqual([
      { when: 'cron(0 ${StartHour} ? * MON-FRI *)', zone, what: 'ec2:startInstances' },
      { when: 'cron(0 ${StartHour} ? * MON-FRI *)', zone, what: 'rds:startDBInstance' },
      { when: 'cron(0 ${StopHour} ? * * *)', zone, what: 'ec2:stopInstances' },
      { when: 'cron(5 ${StopHour} ? * * *)', zone, what: 'rds:stopDBInstance' },
    ]);
    expect([template.Parameters['StartHour']?.Default, template.Parameters['StopHour']?.Default]).toEqual([8, 20]);
  });

  test('the backup and the maintenance of the database fall while it runs', () => {
    const [from, to] = [Number(template.Parameters['StartHour']?.Default) - 1, 19]; // UTC: Tunis is UTC+1 all year
    const hours = (window: unknown) => [...String(window).matchAll(/(\d\d):\d\d/g)].map(([, hour]) => Number(hour));
    for (const hour of [
      only('Database')['PreferredBackupWindow'],
      only('Database')['PreferredMaintenanceWindow'],
    ].flatMap(hours)) {
      expect(hour).toBeGreaterThan(from);
      expect(hour).toBeLessThan(to);
    }
  });

  test('nothing is left to pay after the deletion', () => {
    expect(template.Resources['Database']).toMatchObject({
      DeletionPolicy: 'Delete',
      Properties: { DeleteAutomatedBackups: true, DeletionProtection: false },
    });
    const repositories = Object.values(resources(template, 'AWS::ECR::Repository'));
    expect(repositories.map(({ Properties }) => Properties['EmptyOnDelete'])).toEqual([true, true, true, true]);
    expect(only('Instance')['BlockDeviceMappings']).toMatchObject([{ Ebs: { DeleteOnTermination: true } }]);
  });

  test('the alerts see the cost before the credits, at 50, 80 and 100 % of the month', () => {
    const budgets = resources(templateOf('budgets.yml'), 'AWS::Budgets::Budget');
    for (const { Properties } of Object.values(budgets))
      expect(Properties['Budget']).toMatchObject({ CostTypes: { IncludeCredit: false } });
    const { NotificationsWithSubscribers } = budgets['MonthlyCost']!.Properties as {
      NotificationsWithSubscribers: { Notification: { NotificationType: string; Threshold: number } }[];
    };
    const actual = NotificationsWithSubscribers.filter(n => n.Notification.NotificationType === 'ACTUAL');
    expect(actual.map(n => n.Notification.Threshold)).toEqual([50, 80, 100]);
  });
});

test.describe('AWS: what CloudFront does', () => {
  /** Runs the function of the template on one address, as CloudFront does. */
  const rewritten = (name: string, uri: string) => {
    const code = String(only(name)['FunctionCode']);
    const event = { request: { uri } };
    return (runInNewContext(`${code}; handler(event)`, { event }) as { uri: string }).uri;
  };
  const config = only('Distribution')['DistributionConfig'] as {
    DefaultCacheBehavior: Record<string, unknown>;
    CacheBehaviors: Record<string, unknown>[];
    CustomErrorResponses?: unknown;
  };

  for (const [uri, expected] of [
    ['/api/payins', '/payins'],
    ['/api/hooks/mangopay', '/hooks/mangopay'],
    ['/api/api/x', '/api/x'],
    ['/api/', '/'],
    ['/apiary', '/apiary'],
  ] as const)
    test(`the API gets ${expected} for ${uri}`, () => {
      expect(rewritten('StripApiPrefix', uri)).toBe(expected);
    });

  for (const [uri, expected] of [
    ['/', '/index.html'],
    ['/espace/paiements/pay_1', '/index.html'],
    ['/admin/', '/index.html'],
    ['/main-J264Z227.js', '/main-J264Z227.js'],
    ['/media/logo.svg', '/media/logo.svg'],
  ] as const)
    test(`the bucket gives ${expected} for ${uri}`, () => {
      expect(rewritten('ServeAngularRoutes', uri)).toBe(expected);
    });

  test('an error of the API is not replaced by a page', () => {
    expect(config.CustomErrorResponses).toBeUndefined();
  });

  test('the API and the payment page: every method, no cache, cookies and headers sent, never over http', () => {
    const [cachingDisabled, allViewerExceptHost] = [
      '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
      'b689b0a8-53d0-40ab-baf2-68738e2966ac',
    ];
    expect(config.CacheBehaviors.map(({ PathPattern }) => PathPattern)).toEqual(['/api/*', '/secure-mode/*']);
    for (const behaviour of config.CacheBehaviors) {
      expect(behaviour).toMatchObject({
        TargetOriginId: 'api',
        ViewerProtocolPolicy: 'https-only',
        CachePolicyId: cachingDisabled,
        OriginRequestPolicyId: allViewerExceptHost,
      });
      expect(behaviour['AllowedMethods']).toContain('DELETE');
    }
  });

  test('each answer carries the security headers; no page is shown in a frame', () => {
    for (const behaviour of [config.DefaultCacheBehavior, ...config.CacheBehaviors])
      expect(behaviour['ResponseHeadersPolicyId']).toEqual({ Ref: 'SecurityHeaders' });
    const { SecurityHeadersConfig } = only('SecurityHeaders')['ResponseHeadersPolicyConfig'] as {
      SecurityHeadersConfig: Record<string, { Override: boolean; ContentSecurityPolicy?: string }>;
    };
    // the rest of the policy is in index.html, tested by tests/front: written once. A <meta> cannot say this one
    expect(SecurityHeadersConfig['ContentSecurityPolicy']?.ContentSecurityPolicy).toBe("frame-ancestors 'none'");
    expect(textOf('../../apps/checkout-web/src/index.html')).toContain("default-src 'none'; script-src 'self'");
    for (const { Override } of Object.values(SecurityHeadersConfig)) expect(Override).toBe(false); // the API says more by itself
  });
});

test('CloudFormation takes a template of 51 200 bytes at most without a bucket', () => {
  for (const name of ['template.yml', 'budgets.yml']) expect(Buffer.byteLength(textOf(name))).toBeLessThan(51_200);
});
