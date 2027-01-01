# Somebody who signs up and signs in, for the scripts that read what belongs to a payer. To be sourced.
# The bodies go through stdin: a password on the command line is readable by every process. The cookie is Secure, so curl
# would not send it back over http: its header is written by hand.

post_json() { # url, options of curl; the body on stdin
  curl -fsS -X POST "$1" -H 'Content-Type: application/json' -d @- "${@:2}"
}

sign_up() { # API, e-mail, password, idempotency key -> the payer
  printf '{"firstName":"Ada","lastName":"Lovelace","email":"%s","password":"%s"}' "$2" "$3" | post_json "$1/accounts" -H "Idempotency-Key: $4"
}

sign_in() { # API, e-mail, password -> session=<token>
  printf '{"email":"%s","password":"%s"}' "$2" "$3" | post_json "$1/session" -o /dev/null -D - |
    sed -n 's/^[Ss]et-[Cc]ookie: \(session=[^;]*\).*/\1/p'
}

read_payer() { # API, the payer as sign_up gave it, cookie -> the payer as the API gives it now
  curl -fsS "$1/users/$(sed 's/.*"id":"\([^"]*\)".*/\1/' <<<"$2")" -H "Cookie: $3"
}
