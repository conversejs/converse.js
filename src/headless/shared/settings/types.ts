/**
 * A minimal subset of the Standard Schema (v1) interface.
 * @see https://standardschema.dev
 *
 * Validation libraries such as Zod, Valibot and ArkType all expose this same
 * `~standard` property, so their schemas can be registered for settings too.
 */
export type StandardIssue = {
    message: string;
};

export type StandardResult = {
    value?: unknown;
    issues?: ReadonlyArray<StandardIssue>;
};

export type StandardOptions = {
    libraryOptions?: {
        from_integrator?: boolean; // The value was set by the integrator or a plugin, not by the user
    };
};

/**
 * The options of `api.settings.extend`
 */
export type ExtendSettingsOptions = {
    deep_merge?: string[]; // Settings whose value is merged onto the default instead of replacing it
    schemas?: Record<string, StandardSchemaV1>; // What the settings accept
    widen?: Record<string, StandardSchemaV1>; // What other plugins' settings accept in addition
};

export type StandardSchemaProps = {
    version: 1;
    vendor: string;
    validate: (value: unknown, options?: StandardOptions) => StandardResult | Promise<StandardResult>;
};

export type StandardSchemaV1 = {
    '~standard': StandardSchemaProps;
};
