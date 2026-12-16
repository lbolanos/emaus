import { Column, Entity, Index, ManyToOne, JoinColumn, PrimaryGeneratedColumn } from 'typeorm';
import { User } from './user.entity';

/**
 * Personal access token for the MCP server (specs/mcp-server, D3-a). One row
 * per token the user created from their profile; only the SHA-256 hash is
 * stored — the raw value is shown once at creation and never persisted.
 */
@Entity('api_token')
@Index('idx_api_token_user', ['userId'])
export class ApiToken {
	@PrimaryGeneratedColumn('uuid')
	id!: string;

	@Column({ type: 'varchar', length: 36 })
	userId!: string;

	@ManyToOne(() => User, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'userId' })
	user!: User;

	/** What the user called it ("Claude en mi laptop"). */
	@Column({ type: 'varchar', length: 100 })
	name!: string;

	/** SHA-256 hex of the raw token — unique lookup key. */
	@Column({ type: 'varchar', length: 64, unique: true })
	tokenHash!: string;

	/** First 14 chars of the raw token, to recognize it in the profile list. */
	@Column({ type: 'varchar', length: 16 })
	tokenPrefix!: string;

	/** Space-separated: 'emaus:read' or 'emaus:read emaus:write'. */
	@Column({ type: 'varchar', length: 100 })
	scopes!: string;

	/** 'pat' for personal access tokens; 'oauth' reserved for D3-b (M7). */
	@Column({ type: 'varchar', length: 20, default: 'pat' })
	kind!: string;

	@Column({ type: 'datetime' })
	expiresAt!: Date;

	@Column({ type: 'datetime', nullable: true })
	revokedAt?: Date | null;

	@Column({ type: 'datetime', nullable: true })
	lastUsedAt?: Date | null;

	/** When the user accepted the usage rule (specs/mcp-server, A9). Null on tokens created before it existed. */
	@Column({ type: 'datetime', nullable: true })
	usageRuleAcceptedAt?: Date | null;

	@Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
	createdAt!: Date;
}
