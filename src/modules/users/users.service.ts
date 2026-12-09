import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';

import { EmailAlreadyRegisteredError } from './email-already-registered.error';
import { User } from './user.entity';
import { UserStatus } from './user-status.enum';
import { UserCredentials, UserStatusView } from './users.types';

const UNIQUE_VIOLATION = '23505';
const EMAIL_UNIQUE_INDEX = 'UQ_users_email';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  createActive(email: string, passwordHash: string): Promise<User> {
    return this.create(email, passwordHash, UserStatus.Active);
  }

  createPending(email: string, passwordHash: string): Promise<User> {
    return this.create(email, passwordHash, UserStatus.Pending);
  }

  findByEmail(email: string): Promise<User | null> {
    return this.usersRepository.findOneBy({ email });
  }

  findCredentialsByEmail(email: string): Promise<UserCredentials | null> {
    return this.usersRepository.findOne({
      select: { id: true, status: true, passwordHash: true },
      where: { email },
    });
  }

  findStatusById(id: string): Promise<UserStatusView | null> {
    return this.usersRepository.findOne({
      select: { id: true, status: true },
      where: { id },
    });
  }

  findById(id: string): Promise<User | null> {
    return this.usersRepository.findOne({
      select: { id: true, email: true, status: true },
      where: { id },
    });
  }

  // Only meaningful inside the caller's transaction: the row stays locked until it ends
  lockById(id: string): Promise<UserStatusView | null> {
    return this.usersRepository.findOne({
      select: { id: true, status: true },
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async activate(userId: string): Promise<void> {
    await this.usersRepository.update(
      { id: userId },
      { status: UserStatus.Active },
    );
  }

  private async create(
    email: string,
    passwordHash: string,
    status: UserStatus,
  ): Promise<User> {
    const user = this.usersRepository.create({ email, passwordHash, status });

    try {
      return await this.usersRepository.save(user);
    } catch (error) {
      if (isEmailUniqueViolation(error)) {
        throw new EmailAlreadyRegisteredError();
      }
      throw error;
    }
  }
}

function isEmailUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError = error.driverError as {
    code?: string;
    constraint?: string;
  };
  return (
    driverError.code === UNIQUE_VIOLATION &&
    driverError.constraint === EMAIL_UNIQUE_INDEX
  );
}
