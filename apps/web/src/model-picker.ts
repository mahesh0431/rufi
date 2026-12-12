import { type ModelId, MODELS, type Status } from "@rufi/contracts";

interface PickerModel {
  readonly id: ModelId;
  readonly name: string;
  readonly disabled: boolean;
}

/**
 * Models shown in the picker: all models until provider status loads; once
 * loaded, only signed-in providers' models plus the chat's current model
 * (disabled) if its provider signed out.
 */
export function pickerModels(
  status: Status | undefined,
  currentModel: string | null | undefined,
): readonly PickerModel[] {
  if (status === undefined) {
    return MODELS.map((m) => ({ id: m.id, name: m.name, disabled: false }));
  }
  return MODELS.flatMap<PickerModel>((m) => {
    if (status[m.provider].state === "signed_in") {
      return [{ id: m.id, name: m.name, disabled: false }];
    }
    if (m.id === currentModel) {
      return [{ id: m.id, name: m.name, disabled: true }];
    }
    return [];
  });
}
