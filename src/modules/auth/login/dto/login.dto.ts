import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({
    description: 'Trimmed and lowercased by the server',
    example: '  User@Example.com ',
    format: 'email',
    maxLength: 254,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  // No password policy on sign-in: a policy change must not lock out existing passwords
  @ApiProperty({
    description: 'Used exactly as sent (no trimming)',
    format: 'password',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  password!: string;
}
