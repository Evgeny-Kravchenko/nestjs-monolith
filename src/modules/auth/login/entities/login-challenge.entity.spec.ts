import { getMetadataArgsStorage } from 'typeorm';

import { User } from '@/modules/users/user.entity';

import { LoginChallenge } from './login-challenge.entity';
import { LoginChallengeConsumedReason } from '../login-challenge-consumed-reason.enum';
import { LoginMethod } from '../login-method.enum';

describe('LoginChallenge entity', () => {
  const storage = getMetadataArgsStorage();

  const column = (propertyName: string) => {
    const found = storage
      .filterColumns(LoginChallenge)
      .find((c) => c.propertyName === propertyName);
    if (!found) {
      throw new Error(`Column for property ${propertyName} not found`);
    }
    return found;
  };

  const index = (name: string) =>
    storage.filterIndices(LoginChallenge).find((i) => i.name === name);

  const check = (name: string) =>
    storage.checks.find((c) => c.target === LoginChallenge && c.name === name);

  it('should map to the login_challenges table', () => {
    const table = storage.tables.find((t) => t.target === LoginChallenge);

    expect(table?.name).toBe('login_challenges');
  });

  it('should use an application-generated uuid primary key', () => {
    const generation = storage.generations.find(
      (g) => g.target === LoginChallenge && g.propertyName === 'id',
    );

    expect(column('id').options).toMatchObject({ primary: true, type: 'uuid' });
    expect(generation).toBeUndefined();
  });

  it('should reference users through a required user_id with ON DELETE CASCADE', () => {
    const relation = storage
      .filterRelations(LoginChallenge)
      .find((r) => r.propertyName === 'user');
    const joinColumn = storage.filterJoinColumns(LoginChallenge, 'user').at(0);

    expect(column('userId').options).toMatchObject({
      name: 'user_id',
      type: 'uuid',
    });
    expect(column('userId').options.nullable).toBeFalsy();
    expect(relation?.relationType).toBe('many-to-one');
    expect((relation?.type as () => unknown)()).toBe(User);
    expect(relation?.options.onDelete).toBe('CASCADE');
    expect(joinColumn?.name).toBe('user_id');
  });

  it('should store method as the login_challenges_method_enum enum', () => {
    expect(Object.values(LoginMethod)).toEqual(['otp', 'magic_link']);
    expect(column('method').options).toMatchObject({
      type: 'enum',
      enum: LoginMethod,
      enumName: 'login_challenges_method_enum',
    });
    expect(column('method').options.nullable).toBeFalsy();
  });

  it('should store the secret digest as a required char(64)', () => {
    expect(column('secretHash').options).toMatchObject({
      name: 'secret_hash',
      type: 'char',
      length: 64,
    });
    expect(column('secretHash').options.nullable).toBeFalsy();
  });

  it('should keep last_sent_at required', () => {
    expect(column('lastSentAt').options).toMatchObject({
      name: 'last_sent_at',
      type: 'timestamptz',
    });
    expect(column('lastSentAt').options.nullable).toBeFalsy();
  });

  it('should count wrong entries in a smallint between 0 and 5', () => {
    expect(column('attempts').options).toMatchObject({
      type: 'smallint',
      default: 0,
    });
    expect(check('CHK_login_challenges_attempts')?.expression).toBe(
      'attempts BETWEEN 0 AND 5',
    );
  });

  it('should set consumed_at and consumed_reason together or not at all', () => {
    expect(Object.values(LoginChallengeConsumedReason)).toEqual([
      'confirmed',
      'replaced',
      'attempts_exhausted',
      'user_inactive',
    ]);
    expect(column('consumedAt').options).toMatchObject({
      name: 'consumed_at',
      type: 'timestamptz',
      nullable: true,
    });
    expect(column('consumedReason').options).toMatchObject({
      name: 'consumed_reason',
      type: 'enum',
      enum: LoginChallengeConsumedReason,
      enumName: 'login_challenges_consumed_reason_enum',
      nullable: true,
    });
    expect(check('CHK_login_challenges_consumed')?.expression).toBe(
      '(consumed_at IS NULL) = (consumed_reason IS NULL)',
    );
  });

  it('should allow only one unconsumed challenge per user', () => {
    const unconsumed = index('UQ_login_challenges_user_id_unconsumed');

    expect(unconsumed?.unique).toBe(true);
    expect(unconsumed?.columns).toEqual(['userId']);
    expect(unconsumed?.where).toBe('consumed_at IS NULL');
  });

  it('should index challenges by user and creation time', () => {
    const byUser = index('IDX_login_challenges_user_id_created_at');

    expect(byUser?.unique).toBeFalsy();
    expect(byUser?.columns).toEqual(['userId', 'createdAt']);
  });

  it('should keep created_at as timestamptz with no expires_at or updated_at', () => {
    const properties = storage
      .filterColumns(LoginChallenge)
      .map((c) => c.propertyName);

    expect(column('createdAt').mode).toBe('createDate');
    expect(column('createdAt').options).toMatchObject({
      name: 'created_at',
      type: 'timestamptz',
    });
    expect(properties).not.toContain('expiresAt');
    expect(properties).not.toContain('updatedAt');
  });
});
