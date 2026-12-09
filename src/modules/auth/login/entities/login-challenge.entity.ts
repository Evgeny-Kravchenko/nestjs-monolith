import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';

// Relative on purpose: the TypeORM CLI loads entities without tsconfig-paths, so `@/` breaks there
import { User } from '../../../users/user.entity';

import { LoginChallengeConsumedReason } from '../login-challenge-consumed-reason.enum';
import { LoginMethod } from '../login-method.enum';

@Entity('login_challenges')
@Check('CHK_login_challenges_attempts', 'attempts BETWEEN 0 AND 5')
@Check(
  'CHK_login_challenges_consumed',
  '(consumed_at IS NULL) = (consumed_reason IS NULL)',
)
@Index('UQ_login_challenges_user_id_unconsumed', ['userId'], {
  unique: true,
  where: 'consumed_at IS NULL',
})
// The migration declares created_at DESC; TypeORM indices carry no column order
@Index('IDX_login_challenges_user_id_created_at', ['userId', 'createdAt'])
export class LoginChallenge {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;

  @Column({
    type: 'enum',
    enum: LoginMethod,
    enumName: 'login_challenges_method_enum',
  })
  method!: LoginMethod;

  @Column({ name: 'secret_hash', type: 'char', length: 64 })
  secretHash!: string;

  @Column({ name: 'last_sent_at', type: 'timestamptz' })
  lastSentAt!: Date;

  @Column({ type: 'smallint', default: 0 })
  attempts!: number;

  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt!: Date | null;

  @Column({
    name: 'consumed_reason',
    type: 'enum',
    enum: LoginChallengeConsumedReason,
    enumName: 'login_challenges_consumed_reason_enum',
    nullable: true,
  })
  consumedReason!: LoginChallengeConsumedReason | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
