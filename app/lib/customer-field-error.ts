/** A correctable form value rejected before the customer insert. */
export class CustomerFieldError extends Error {
  field:string;
  constructor(field:string,message:string) {
    super(message);
    this.field=field;
  }
}
