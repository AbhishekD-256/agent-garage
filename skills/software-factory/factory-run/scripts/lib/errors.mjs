// One error type for everything the factory refuses or fails on. `code` is stable and tested;
// `message` is for people.
export class FactoryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "FactoryError";
    this.code = code;
  }
}
