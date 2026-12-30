export type Field = {
    type: 'text' | 'checkbox';
    label: string; // The form label for the input field.
    name: string; // The name for the input field.
    challenge?: string; // A challenge value that must be provided by the user.
    challenge_failed?: boolean;
    placeholder?: string; // The placeholder for the input field.
    required?: boolean; // Whether the field is required or not
    separate?: boolean; // Whether to set a checkbox apart from the fields above it, as it's of another kind
    value?: string; // Filled in on confirmation, and for a checkbox whenever it's ticked or unticked
};

// What the buttons of a confirm modal say
export type ConfirmButtons = {
    confirm?: string;
    cancel?: string;
};

export type ToastProperties = {
    title?: string;
    body?: string;
    name: string;
    type: 'info' | 'danger';
};
